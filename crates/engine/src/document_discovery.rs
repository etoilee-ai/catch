//! Bounded root workers keep filesystem latency away from the synchronous writer.
#[cfg(test)]
mod tests;
mod walk;

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

use crate::{Engine, EngineError, folders::Folders};
use catch_store::{DocumentSession, is_under};
use walk::{Batch, Walk, scan};

const SLICE: Duration = Duration::from_millis(50);
const MAX_WORKERS: usize = 2;
type Observation = (DocumentSession, PathBuf, i64);

#[derive(Default)]
pub(crate) struct Discovery {
    walks: BTreeMap<String, Walk>,
    pending: BTreeMap<String, Receiver<Batch>>,
    after: Option<String>,
}

impl Discovery {
    fn accept(&mut self, cwd: &str, batch: Batch, found: &mut Vec<Observation>) {
        self.pending.remove(cwd);
        if let Some(walk) = batch.walk {
            self.walks.insert(cwd.to_owned(), walk);
        } else {
            self.walks.remove(cwd);
        }
        found.extend(batch.found);
    }

    fn collect(&mut self, found: &mut Vec<Observation>) {
        for cwd in self.pending.keys().cloned().collect::<Vec<_>>() {
            match self.pending[&cwd].try_recv() {
                Ok(batch) => self.accept(&cwd, batch, found),
                Err(mpsc::TryRecvError::Disconnected) => {
                    self.pending.remove(&cwd);
                }
                Err(mpsc::TryRecvError::Empty) => {}
            }
        }
    }

    fn next(
        &self,
        sessions: &BTreeMap<String, Vec<DocumentSession>>,
        visited: &BTreeSet<String>,
    ) -> Option<String> {
        let available = |cwd: &String| !visited.contains(cwd) && !self.pending.contains_key(cwd);
        // Finish bounded snapshots before allocating another, so idle queues stay bounded too.
        self.walks.keys().find(|cwd| sessions.contains_key(*cwd) && available(cwd)).cloned().or_else(|| {
            let roots =
                self.walks.len() + self.pending.keys().filter(|cwd| !self.walks.contains_key(*cwd)).count();
            if roots >= MAX_WORKERS {
                return None;
            }
            sessions
                .keys()
                .filter(|cwd| available(cwd))
                .find(|cwd| self.after.as_ref().is_none_or(|last| *cwd > last))
                .or_else(|| sessions.keys().find(|cwd| available(cwd)))
                .cloned()
        })
    }
}

impl Engine {
    pub(crate) fn discover_documents(&mut self) -> Result<(), EngineError> {
        let mut found = Vec::new();
        self.document_discovery.collect(&mut found);
        let mut sessions: BTreeMap<String, Vec<DocumentSession>> = BTreeMap::new();
        for session in self.reader().document_sessions()? {
            sessions.entry(session.cwd.clone()).or_default().push(session);
        }
        self.document_discovery.walks.retain(|cwd, _| sessions.contains_key(cwd));
        let excluded = self.reader().excluded_dirs()?;
        let instructions = catch_source::instruction_files(&self.adapters);
        let deadline = Instant::now() + SLICE;
        let mut visited = BTreeSet::new();
        while Instant::now() < deadline && found.len() < 512 {
            let mut spawned = Vec::new();
            while self.document_discovery.pending.len() < MAX_WORKERS
                && found.len() + (spawned.len() + 1) * 256 <= 512
            {
                let Some(cwd) = self.document_discovery.next(&sessions, &visited) else { break };
                visited.insert(cwd.clone());
                let folder_policy = Folders::discovery_policy(self.reader(), &self.host)?;
                let excluded = excluded.clone();
                let instructions = instructions.clone();
                let windows = sessions[&cwd].clone();
                let state = self
                    .document_discovery
                    .walks
                    .remove(&cwd)
                    .unwrap_or_else(|| Walk::new(PathBuf::from(&cwd)));
                self.document_discovery.after = Some(cwd.clone());
                let (send, receive) = mpsc::sync_channel(1);
                if std::thread::Builder::new()
                    .name("document-discovery".into())
                    .spawn(move || {
                        let allowed = |path: &Path| {
                            folder_policy(path)
                                && !excluded.iter().any(|dir| is_under(&path.to_string_lossy(), dir))
                        };
                        let _ = send.send(scan(state, &windows, &allowed, &instructions));
                    })
                    .is_ok()
                {
                    self.document_discovery.pending.insert(cwd.clone(), receive);
                    spawned.push(cwd);
                }
            }
            if spawned.is_empty() {
                break;
            }
            // Old outstanding workers are only polled. New workers share one deadline, not one
            // timeout each, so a hung root neither adds recurring waits nor monopolizes the pool.
            for cwd in spawned {
                match self.document_discovery.pending[&cwd]
                    .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                {
                    Ok(batch) => self.document_discovery.accept(&cwd, batch, &mut found),
                    Err(mpsc::RecvTimeoutError::Disconnected) => {
                        self.document_discovery.pending.remove(&cwd);
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                }
            }
        }
        self.store.record_documents(&found)?;
        Ok(())
    }
}
