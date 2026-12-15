//! Crash-loop protection. Reading a source file or extracting a document's text runs code over
//! data Catch does not control, and some failures there end the process instead of unwinding to
//! [`crate::quarantine`]: a stack overflow, an aborted allocation. The next launch would read the
//! same file and end the same way. So before such work the engine writes what it works on to a
//! breadcrumb in the data directory and removes it once the work is over; a breadcrumb the next
//! engine finds names work that a process ended during. That is a strike against the file
//! version, and the second isolates it until the user retries or the version changes: a document
//! or an archived version that changes, a source file rewritten rather than appended to.
//!
//! Each process keeps breadcrumbs of its own in `breadcrumbs/`, beside a lock file it holds while it
//! runs, which the system releases when the process ends, however it ends. A lock file another
//! process can take therefore belongs to a process that is gone, and its breadcrumbs are what it
//! was doing when it ended. The sync thread, the document worker and a conversion that worker left
//! running past its wait work at the same time, so each has a lane: a breadcrumb file of its own.

use std::fs::{self, File, OpenOptions, TryLockError};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use catch_store::{DocumentVersion, FileKey, QuarantineReason, QuarantineStage};
use serde::{Deserialize, Serialize};

use crate::runtime_log::{Details, Event, record_with};
use crate::{Engine, EngineError};

/// One unclean exit can have another cause, such as the system ending Catch or the user forcing
/// it to quit; a second during the same file version is taken to be that version's.
const STRIKES: u32 = 2;

const DIR: &str = "breadcrumbs";
const LANES: [&str; 3] = ["sync", "documents", "conversions"];

/// Tells apart the breadcrumbs of engines that do not share theirs within one process.
static OPENED: AtomicU64 = AtomicU64::new(0);

/// Work over one version of a file, which can end the process.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum Work {
    /// Reading what was appended to a source file, from where its read starts (see
    /// `quarantine::read_start`), which what the agent appends leaves as it was.
    Source { agent: String, path: String, generation: String },
    /// Parsing a file version's archived records into the index.
    Archive { agent: String, path: String, generation: String },
    /// Extracting a document's text for search.
    Document { path: String, size: i64, modified_secs: i64, modified_nanos: u32, index_version: u32 },
}

impl Work {
    pub(crate) fn document(path: &str, version: DocumentVersion) -> Self {
        Self::Document {
            path: path.to_owned(),
            size: version.size,
            modified_secs: version.modified_secs,
            modified_nanos: version.modified_nanos,
            index_version: version.index_version,
        }
    }

    /// What it was and whose file, never which file.
    fn details(&self) -> Details {
        match self {
            Self::Source { agent, .. } => Details::interrupted("source", Some(agent)),
            Self::Archive { agent, .. } => Details::interrupted("archive", Some(agent)),
            Self::Document { .. } => Details::interrupted("document", None),
        }
    }
}

/// What a lane's file holds.
#[derive(Default, Serialize, Deserialize)]
struct Crumb {
    working: Option<Work>,
    struck: Option<Strikes>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Strikes {
    work: Work,
    count: u32,
}

/// The strikes a gone process's lane file at `path` leaves: those it carried, and one for the work
/// it was doing when it ended.
fn left_at(path: &Path) -> Option<Strikes> {
    let crumb: Crumb = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    let Some(work) = crumb.working else { return crumb.struck };
    record_with(Event::UncleanExit, &work.details());
    let count = crumb.struck.filter(|struck| struck.work == work).map_or(0, |struck| struck.count);
    Some(Strikes { work, count: count + 1 })
}

/// This process's claim on its breadcrumb files: the lock on `<id>.lock`.
struct Owner {
    dir: PathBuf,
    id: String,
    _lock: File,
}

impl Owner {
    /// A later process can get an ended one's process id, so an identity whose lock file exists
    /// already is another process's, ended or not, for the scan to take over or leave alone.
    fn claim(dir: &Path) -> Option<Self> {
        fs::create_dir_all(dir).ok()?;
        loop {
            let id = format!("{}-{}", std::process::id(), OPENED.fetch_add(1, Ordering::Relaxed));
            match OpenOptions::new().write(true).create_new(true).open(dir.join(format!("{id}.lock"))) {
                Ok(lock) => {
                    lock.try_lock().ok()?;
                    return Some(Self { dir: dir.to_owned(), id, _lock: lock });
                }
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(_) => return None,
            }
        }
    }

    fn lane(&self, lane: &str) -> PathBuf {
        self.dir.join(format!("{}.{lane}.json", self.id))
    }
}

/// The processes whose breadcrumbs lie in `dir` and have ended, each with its lock, held until
/// its files go so no other process counts them too; and the breadcrumb files of no process.
fn gone(dir: &Path) -> (Vec<(String, File)>, Vec<PathBuf>) {
    let names: Vec<String> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    let ids: Vec<&str> = names.iter().filter_map(|name| name.strip_suffix(".lock")).collect();
    let processes = ids
        .iter()
        .filter_map(|id| {
            let lock = OpenOptions::new().write(true).open(dir.join(format!("{id}.lock"))).ok()?;
            // A process that runs holds its lock, this one's other engines included.
            match lock.try_lock() {
                Ok(()) => Some(((*id).to_owned(), lock)),
                Err(TryLockError::WouldBlock | TryLockError::Error(_)) => None,
            }
        })
        .collect();
    // Files beside no lock file, such as a write an ended process left half done, are no process's.
    let orphans = names
        .iter()
        .filter(|name| !name.ends_with(".lock") && name.split('.').next().is_none_or(|id| !ids.contains(&id)))
        .map(|name| dir.join(name))
        .collect();
    (processes, orphans)
}

/// One thread of work and its breadcrumb file.
pub(crate) struct Lane {
    /// None when this process could not claim breadcrumbs: it then writes none.
    path: Option<PathBuf>,
    state: Mutex<State>,
    /// Work that outlives the engine, as a conversion can, keeps the claim on its file.
    _owner: Option<Arc<Owner>>,
}

struct State {
    /// Strikes against the work earlier exits interrupted. Every write carries them, so the work
    /// that follows does not erase them, until that work itself gets through.
    struck: Option<Strikes>,
    /// The app quits: nothing this lane writes after would be under way when the process ends.
    quit: bool,
}

impl Lane {
    fn new(owner: Option<&Arc<Owner>>, lane: &str, struck: Option<Strikes>) -> Arc<Self> {
        let lane = Self {
            path: owner.map(|owner| owner.lane(lane)),
            state: Mutex::new(State { struck, quit: false }),
            _owner: owner.cloned(),
        };
        lane.write(None, &lane.state().struck);
        Arc::new(lane)
    }

    /// Records `work` as under way until the returned guard drops.
    pub(crate) fn begin(self: &Arc<Self>, work: Work) -> Working {
        let state = self.state();
        if !state.quit {
            self.write(Some(&work), &state.struck);
        }
        drop(state);
        Working { lane: Arc::clone(self), work }
    }

    /// The work whose strikes call for isolating its file version.
    fn due(&self) -> Option<Work> {
        self.state()
            .struck
            .as_ref()
            .filter(|struck| struck.count >= STRIKES)
            .map(|struck| struck.work.clone())
    }

    /// `work`'s isolation is stored, which keeps it from running again.
    fn isolated(&self, work: &Work) {
        let mut state = self.state();
        if state.struck.as_ref().is_some_and(|struck| struck.work == *work) {
            state.struck = None;
            self.write(None, &state.struck);
        }
    }

    /// The app quits: the lane keeps its strikes for the process after this one and records no
    /// more work.
    fn quit(&self) {
        let mut state = self.state();
        if !state.quit {
            state.quit = true;
            self.write(None, &state.struck);
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Replaces the file in one rename, or removes it when there is nothing to keep. Callers hold
    /// the `state` lock, so writes from the worker and a conversion it left running never cross.
    /// A process that ends keeps what it wrote to the system, so nothing is synced to disk; a power
    /// loss that loses a breadcrumb only loses a strike. Failing to write is not a reason to stop
    /// reading: the store, in the same directory, reports a directory Catch cannot write.
    fn write(&self, working: Option<&Work>, struck: &Option<Strikes>) {
        let Some(path) = &self.path else { return };
        if working.is_none() && struck.is_none() {
            let _ = fs::remove_file(path);
            return;
        }
        let crumb = Crumb { working: working.cloned(), struck: struck.clone() };
        let Ok(bytes) = serde_json::to_vec(&crumb) else { return };
        let partial = path.with_extension("partial");
        if fs::write(&partial, bytes).is_ok() {
            let _ = fs::rename(&partial, path);
        }
    }
}

/// Work under way. Dropping it, however the work ended short of ending the process, removes its
/// breadcrumb.
pub(crate) struct Working {
    lane: Arc<Lane>,
    work: Work,
}

impl Drop for Working {
    fn drop(&mut self) {
        let mut state = self.lane.state();
        // The work got through, so what ended the process before was not this file version.
        let cleared = state.struck.as_ref().is_some_and(|struck| struck.work == self.work);
        if cleared {
            state.struck = None;
        }
        // After quitting, the lane shows no work under way already.
        if cleared || !state.quit {
            self.lane.write(None, &state.struck);
        }
    }
}

/// The document worker's lanes: one for the text it reads itself, one for the conversion it hands
/// to the background slot, which can go on after the worker moved to other files.
#[derive(Clone)]
pub(crate) struct DocumentLanes {
    pub(crate) text: Arc<Lane>,
    pub(crate) conversion: Arc<Lane>,
}

/// The engine's lanes.
pub(crate) struct Breadcrumbs {
    pub(crate) sync: Arc<Lane>,
    pub(crate) documents: DocumentLanes,
}

impl Breadcrumbs {
    /// Claims breadcrumbs for this process in `data_dir` and takes over those of processes that
    /// ended there: each one's work under way is a strike, and the strikes they carried go on.
    pub(crate) fn open(data_dir: &Path) -> Self {
        let dir = data_dir.join(DIR);
        let owner = Owner::claim(&dir).map(Arc::new);
        let (processes, orphans) = if owner.is_some() { gone(&dir) } else { Default::default() };
        let mut left: [Option<Strikes>; 3] = Default::default();
        for (id, _) in &processes {
            for (lane, slot) in LANES.iter().zip(&mut left) {
                let found = left_at(&dir.join(format!("{id}.{lane}.json")));
                // Two processes can carry the same strike, so they are not added up.
                if found.as_ref().map(|found| found.count) > slot.as_ref().map(|slot| slot.count) {
                    *slot = found;
                }
            }
        }
        let [sync, text, conversion] = left;
        let breadcrumbs = Self {
            sync: Lane::new(owner.as_ref(), LANES[0], sync),
            documents: DocumentLanes {
                text: Lane::new(owner.as_ref(), LANES[1], text),
                conversion: Lane::new(owner.as_ref(), LANES[2], conversion),
            },
        };
        // The strikes are this process's now; only then go the files that held them.
        for (id, lock) in processes {
            for lane in LANES {
                let _ = fs::remove_file(dir.join(format!("{id}.{lane}.json")));
            }
            let _ = fs::remove_file(dir.join(format!("{id}.lock")));
            drop(lock);
        }
        for orphan in orphans {
            let _ = fs::remove_file(orphan);
        }
        breadcrumbs
    }

    /// The app quits, perhaps while work goes on, as the document worker's and a conversion's do,
    /// even after their engine went: the process ending then is no crash, so no lane records work
    /// under way any more. Their strikes stay, beside the lock file, for the process that takes
    /// these breadcrumbs over once this one has ended.
    pub(crate) fn quit(&self) {
        for lane in self.lanes() {
            lane.quit();
        }
    }

    fn lanes(&self) -> [Arc<Lane>; 3] {
        [Arc::clone(&self.sync), Arc::clone(&self.documents.text), Arc::clone(&self.documents.conversion)]
    }
}

impl Engine {
    /// Isolates each file version two unclean exits interrupted, before anything reads it again.
    /// Returns whether that isolated a document, which document work planned earlier does not know.
    pub(crate) fn isolate_crashed(&mut self) -> Result<bool, EngineError> {
        let mut documents = false;
        for lane in self.breadcrumbs.lanes() {
            let Some(work) = lane.due() else { continue };
            match &work {
                Work::Source { agent, path, generation } => self.store.quarantine_file(
                    FileKey { agent, path },
                    QuarantineStage::Source,
                    generation,
                    QuarantineReason::Crashed,
                )?,
                Work::Archive { agent, path, generation } => self.store.quarantine_file(
                    FileKey { agent, path },
                    QuarantineStage::Archive,
                    generation,
                    QuarantineReason::Crashed,
                )?,
                Work::Document { path, size, modified_secs, modified_nanos, index_version } => {
                    let version = DocumentVersion {
                        size: *size,
                        modified_secs: *modified_secs,
                        modified_nanos: *modified_nanos,
                        index_version: *index_version,
                    };
                    self.store.quarantine_document(path, &version)?;
                    documents = true;
                }
            }
            record_with(Event::CrashIsolated, &work.details());
            lane.isolated(&work);
        }
        Ok(documents)
    }
}

/// Ends a test's child process where its test asks, as a crash there would: without unwinding or
/// running destructors. Asked with `-quit` after the name, it stops the work there instead, for
/// the test to quit while the work runs.
#[cfg(test)]
pub(crate) fn exit_if_asked(during: &str) {
    let asked = std::env::var("CATCH_TEST_EXIT_DURING").ok();
    if asked.as_deref() == Some(during) {
        std::process::exit(77);
    }
    if asked.is_some_and(|asked| asked.strip_suffix("-quit") == Some(during)) {
        STALLED.store(true, std::sync::atomic::Ordering::SeqCst);
        loop {
            std::thread::park();
        }
    }
}

/// Work stopped where its test asked.
#[cfg(test)]
pub(crate) static STALLED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(test)]
impl DocumentLanes {
    /// Lanes for extraction that tests run outside an engine.
    pub(crate) fn in_dir(dir: &Path) -> Self {
        Breadcrumbs::open(dir).documents
    }
}

#[cfg(test)]
impl Lane {
    /// The file this lane writes.
    pub(crate) fn file(&self) -> PathBuf {
        self.path.clone().expect("breadcrumbs claimed")
    }
}

#[cfg(test)]
mod tests;
