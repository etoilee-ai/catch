//! One bounded extraction worker returns observations; only the engine writes the index.
mod extract;
#[cfg(test)]
mod tests;

use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::time::Instant;

use catch_store::DocumentVersion;

use crate::breadcrumb::DocumentLanes;
use crate::{Engine, EngineError, folders::Folders};
use extract::{Outcome, Retry, extract, supported};

// A stalled filesystem read cannot accumulate replacement workers across engine recovery.
static ACTIVE: AtomicBool = AtomicBool::new(false);
const BATCH: usize = 32;

struct Slot;
impl Drop for Slot {
    fn drop(&mut self) {
        ACTIVE.store(false, Ordering::Release);
    }
}

struct Job {
    path: String,
    previous: Option<DocumentVersion>,
    retry: Option<Retry>,
    admission: u64,
    /// The version whose extraction ended the process twice.
    isolated: Option<DocumentVersion>,
}

struct Batch {
    results: Vec<(Job, Outcome)>,
    remaining: VecDeque<Job>,
}

struct Pending {
    jobs: HashMap<String, u64>,
    receive: Receiver<Option<Batch>>,
}

#[derive(Default)]
pub(crate) struct Indexer {
    generation: u64,
    admitted: HashMap<String, u64>,
    excluded: Vec<String>,
    retries: HashMap<String, Retry>,
    queue: VecDeque<Job>,
    pending: Option<Pending>,
}

impl Engine {
    /// No filesystem access: sync/edits prune the cache and snapshot current admission.
    pub(crate) fn plan_document_index(&mut self) -> Result<(), EngineError> {
        let instructions = catch_source::instruction_files(&self.adapters);
        let paths = catch_query::artifact::body_candidates(self.reader(), &self.host, &instructions)?;
        let versions = self.reader().document_versions()?;
        let isolated = self.reader().quarantined_documents()?;
        let excluded = self.reader().excluded_dirs()?;
        let index = &mut self.document_index;
        index.generation = index.generation.wrapping_add(1);
        // Exclusions can affect a symlink's target as well as its recorded path.
        if excluded != index.excluded {
            index.admitted.clear();
            index.retries.clear();
            index.excluded = excluded;
        }
        let admitted: HashMap<_, _> = paths
            .into_iter()
            .filter(|p| supported(p))
            .map(|path| {
                let admission = index.admitted.get(&path).copied().unwrap_or(index.generation);
                (path, admission)
            })
            .collect();
        index.queue = admitted
            .iter()
            .filter(|(path, admission)| {
                index.pending.as_ref().is_none_or(|pending| pending.jobs.get(*path) != Some(*admission))
            })
            .map(|(path, &admission)| Job {
                previous: versions.get(path).copied(),
                retry: index.retries.get(path).copied(),
                isolated: isolated.get(path).copied(),
                path: path.clone(),
                admission,
            })
            .collect();
        index.retries.retain(|path, _| admitted.contains_key(path));
        index.admitted = admitted;
        self.store.retain_document_bodies(&index.admitted.keys().cloned().collect())?;
        Ok(())
    }

    /// Poll without waiting, then admit at most one worker. Returns whether more work remains.
    /// The callback only wakes the existing writer loop; it never writes or carries body text.
    pub(crate) fn index_documents(&mut self, wake: Arc<dyn Fn() + Send + Sync>) -> Result<bool, EngineError> {
        self.fence()?;
        if self.isolate_crashed()? {
            self.plan_document_index()?;
        }
        self.collect_document_bodies()?;
        if self.document_index.pending.is_some() {
            return Ok(true);
        }
        if self.document_index.queue.is_empty() {
            return Ok(false);
        }
        let policy = Folders::discovery_policy(self.reader(), &self.host)?;
        let excluded = self.reader().excluded_dirs()?;
        if ACTIVE.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
            return Ok(true);
        }
        let slot = Slot;
        let index = &mut self.document_index;
        let jobs: VecDeque<_> = index.queue.drain(..BATCH.min(index.queue.len())).collect();
        let reserved = jobs.iter().map(|job| (job.path.clone(), job.admission)).collect();
        let (send, receive) = mpsc::sync_channel(1);
        let lanes = self.breadcrumbs.documents.clone();
        std::thread::Builder::new()
            .name("document-index".into())
            .spawn(move || {
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    extract_batch(jobs, &policy, &excluded, &lanes)
                }))
                .ok();
                drop(slot);
                let _ = send.send(result);
                wake();
            })
            .map_err(catch_store::StoreError::from)?;
        index.pending = Some(Pending { jobs: reserved, receive });
        Ok(true)
    }

    fn collect_document_bodies(&mut self) -> Result<(), EngineError> {
        let Some(pending) = &self.document_index.pending else { return Ok(()) };
        let batch = match pending.receive.try_recv() {
            Ok(batch) => batch,
            Err(mpsc::TryRecvError::Empty) => return Ok(()),
            Err(mpsc::TryRecvError::Disconnected) => None,
        };
        self.document_index.pending = None;
        let Some(batch) = batch else { return Ok(()) };
        let index = &mut self.document_index;
        for job in batch.remaining.into_iter().rev() {
            if index.admitted.get(&job.path) == Some(&job.admission) {
                index.queue.push_front(job);
            }
        }
        for (job, outcome) in batch.results {
            if index.admitted.get(&job.path) != Some(&job.admission) {
                continue;
            }
            let path = job.path;
            // Another version was read, or the file went: the isolated version is no more. A file
            // that cannot be looked at for now may still be that version, which stays isolated.
            if job.isolated.is_some()
                && matches!(outcome, Outcome::Indexed(..) | Outcome::Retry(..) | Outcome::Gone)
            {
                self.store.release_document(&path)?;
            }
            match outcome {
                Outcome::Unchanged => {}
                Outcome::Remove | Outcome::Gone => {
                    index.retries.remove(&path);
                    self.store.remove_document_body(&path)?;
                }
                Outcome::Retry(retry) => {
                    self.store.remove_document_body(&path)?;
                    index.retries.insert(path, retry);
                }
                Outcome::Indexed(version, text) => {
                    index.retries.remove(&path);
                    self.store.put_document_body(&path, &version, text.as_deref())?;
                }
            }
        }
        Ok(())
    }
}

fn extract_batch(
    mut jobs: VecDeque<Job>,
    policy: &impl Fn(&std::path::Path) -> bool,
    excluded: &[String],
    lanes: &DocumentLanes,
) -> Batch {
    let mut results = Vec::new();
    while let Some(job) = jobs.pop_front() {
        let outcome = extract(&job, Instant::now(), policy, excluded, lanes);
        let converted = matches!(outcome, Outcome::Indexed(..) | Outcome::Retry(..));
        results.push((job, outcome));
        if converted {
            break;
        }
    }
    Batch { results, remaining: jobs }
}
