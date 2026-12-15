//! Reading a working directory for its project identity waits as long as its file system does: a
//! disconnected network share, a sleeping external drive or `\\wsl$` while WSL is stopped can hold
//! each read for tens of seconds. The reads run on bounded worker threads. The grouping passes of a
//! sync or an edit wait for the workers they start at most one deadline in all and only poll older
//! ones, so the single writer keeps taking the user's edits and can quit on time.

use std::collections::{HashMap, HashSet, VecDeque};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use catch_domain::{GroupingIssue, GroupingReason, HostEnv, Observation, ObservationStatus};

use crate::folders::Folders;
use crate::runtime_log::{Event, record};
use crate::{Engine, EngineError, project};

#[cfg(test)]
mod late_tests;
#[cfg(test)]
mod tests;

/// How long a read may take before its directory counts as unreadable for now, and how long a sync
/// or an edit waits for reads in all, over every grouping pass it runs: a sync groups after each
/// batch it imports and again at the end. A local directory answers within milliseconds; a stalled
/// one holds the writer this long once per backoff.
const DEADLINE: Duration = Duration::from_secs(1);
/// A directory that stalled is not read again for this long. The periodic sync runs every 30
/// seconds while a share stays disconnected, a drive asleep or WSL stopped for minutes, so this
/// turns a wait and a write on every sync into at most one of each per ten minutes. The stalled
/// read's own answer is still used as soon as it arrives.
const BACKOFF: Duration = Duration::from_secs(10 * 60);
/// Reads at once that are still within the deadline, enough to read a first import's directories
/// quickly. A read past the deadline is blocked in the file system and leaves its slot to other
/// directories, so a dead share cannot keep local ones from being read.
const MAX_READS: usize = 8;
/// Worker threads at most, blocked reads included. A blocked read parks its thread in the kernel
/// until the file system answers: it costs little memory but cannot be cancelled. 32 lets a dead
/// share hold 24 directories while eight reads still run for the others, and keeps a stuck mount
/// from taking more threads than that.
const MAX_THREADS: usize = 32;

/// Starts the key of a Git directory read: no path holds a NUL, so it cannot meet a working
/// directory read of the same path.
const GIT_DIR: &str = "\0git-dir:";

/// What a read of a working directory needs.
pub(crate) struct Context {
    pub(crate) host: HostEnv,
    pub(crate) markers: Vec<&'static str>,
    pub(crate) folders: Folders,
    /// The paths are Git directories read only for their remote, not working directories.
    pub(crate) git_dirs: bool,
}

/// Reads one working directory; tests stand in a file system that stalls.
pub(crate) type Probe = Arc<dyn Fn(&Path, &Context) -> Observation + Send + Sync>;

type Answer = (String, Observation);
type Wake = Arc<dyn Fn() + Send + Sync>;

/// A read a worker is still running.
struct Read {
    since: Instant,
    /// Which came first, a pass giving up on the read or the worker answering it: the second
    /// wakes the writer, whose next sync applies the answer instead of the periodic one.
    late: Arc<AtomicU8>,
}

const RUNNING: u8 = 0;
const GAVE_UP: u8 = 1;
const ANSWERED: u8 = 2;

/// Whether a sync or an edit runs, and whether an answer to a read one of its passes gave up on
/// was sent after its last collection. Its later passes collect and use such an answer, so only
/// one that is still uncollected when it finishes needs another sync. A worker sends its answer
/// and a pass collects under this lock, so neither can slip between the other's two steps.
#[derive(Default)]
struct Collecting {
    busy: bool,
    missed: bool,
}

impl Collecting {
    /// An answer to a read a pass gave up on is waiting in the channel; returns whether to wake
    /// the writer now, as nothing runs that would collect it.
    fn waiting(&mut self) -> bool {
        self.missed |= self.busy;
        !self.busy
    }
}

fn lock(collecting: &Mutex<Collecting>) -> MutexGuard<'_, Collecting> {
    collecting.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(crate) struct Probes {
    probe: Probe,
    send: Sender<Answer>,
    answers: Receiver<Answer>,
    /// Directories a worker is reading.
    running: HashMap<String, Read>,
    /// Directories that stalled, with when they may be read again.
    retry_after: HashMap<String, Instant>,
    /// Answers no pass has used yet: a pass asks only for its own conversations' directories.
    arrived: HashMap<String, Observation>,
    /// What the current sync or edit has spent waiting for reads; it may wait until `DEADLINE`.
    waited: Duration,
    wake: Option<Wake>,
    collecting: Arc<Mutex<Collecting>>,
}

impl Default for Probes {
    fn default() -> Self {
        let (send, answers) = mpsc::channel();
        Self {
            probe: Arc::new(read),
            send,
            answers,
            running: HashMap::new(),
            retry_after: HashMap::new(),
            arrived: HashMap::new(),
            waited: Duration::ZERO,
            wake: None,
            collecting: Arc::default(),
        }
    }
}

impl Probes {
    /// A sync or an edit starts: its grouping passes share one deadline of waiting, and only the
    /// time they spend waiting counts against it.
    pub(crate) fn begin(&mut self) {
        self.waited = Duration::ZERO;
        lock(&self.collecting).busy = true;
    }

    /// The sync or edit is done: an answer that came after its last collection wakes the writer.
    pub(crate) fn finish(&mut self) {
        let missed = {
            let mut collecting = lock(&self.collecting);
            collecting.busy = false;
            std::mem::take(&mut collecting.missed)
        };
        if missed && let Some(wake) = &self.wake {
            wake();
        }
    }

    /// Reads each of `wanted` that has no read running and did not stall recently, and returns
    /// what is known of each now: what a read found, including an answer that arrived after an
    /// earlier pass gave up on it, or for a read running longer than the deadline, that the
    /// directory is unreadable. Any other directory is left out: its read is younger than the
    /// deadline, no read could start, or it stalled recently and a pass already used its answer.
    fn round(&mut self, wanted: &[String], cx: Context) -> HashMap<String, Observation> {
        let start = Instant::now();
        self.retry_after.retain(|_, at| *at > start);
        self.collect();
        let mut queue: VecDeque<&String> = wanted
            .iter()
            .filter(|cwd| {
                !self.arrived.contains_key(*cwd)
                    && !self.running.contains_key(*cwd)
                    && !self.retry_after.contains_key(*cwd)
            })
            .collect();
        let cx = Arc::new(cx);
        let deadline = start + DEADLINE.saturating_sub(self.waited);
        let mut started = Vec::new();
        let mut now = start;
        loop {
            while self.free(now)
                && let Some(cwd) = queue.pop_front()
            {
                if self.spawn(cwd, &cx, now) {
                    started.push(cwd);
                }
            }
            if !started.iter().any(|cwd| self.running.contains_key(*cwd)) {
                break;
            }
            let waiting = Instant::now();
            let answer = self.answers.recv_timeout(deadline.saturating_duration_since(waiting));
            self.waited += waiting.elapsed();
            match answer {
                Ok(answer) => self.accept(answer),
                Err(_) => break,
            }
            now = Instant::now();
        }
        self.collect();
        self.answer(wanted)
    }

    /// Whether a read is blocked past the deadline: a file system is not answering, and reads
    /// that can wait stay away until it does.
    pub(crate) fn stalled(&mut self) -> bool {
        // A read that answered after its pass gave up is no longer blocked. No pass uses its answer
        // here, so a wake owed for it stays owed.
        let collecting = Arc::clone(&self.collecting);
        let _collecting = lock(&collecting);
        while let Ok(answer) = self.answers.try_recv() {
            self.accept(answer);
        }
        let now = Instant::now();
        self.running.values().any(|read| now.duration_since(read.since) >= DEADLINE)
    }

    /// Whether another read may start now, given the reads still running.
    fn free(&self, now: Instant) -> bool {
        let reading = self.running.values().filter(|read| now.duration_since(read.since) < DEADLINE).count();
        reading < MAX_READS && self.running.len() < MAX_THREADS
    }

    fn spawn(&mut self, cwd: &str, cx: &Arc<Context>, since: Instant) -> bool {
        let (probe, cx, send, owned) =
            (Arc::clone(&self.probe), Arc::clone(cx), self.send.clone(), cwd.to_owned());
        let (late, wake, collecting) =
            (Arc::new(AtomicU8::new(RUNNING)), self.wake.clone(), Arc::clone(&self.collecting));
        let answered = Arc::clone(&late);
        let spawned = std::thread::Builder::new().name("project-probe".into()).spawn(move || {
            // A read that panics failed to read; the panic hook records the panic itself.
            let seen = catch_unwind(AssertUnwindSafe(|| probe(Path::new(&owned), &cx)))
                .unwrap_or_else(|_| unreadable(&owned));
            let wake_now = {
                let mut collecting = lock(&collecting);
                // The engine that asked may be gone, recovered from damage; nobody waits then.
                let _ = send.send((owned, seen));
                answered.swap(ANSWERED, Ordering::SeqCst) == GAVE_UP && collecting.waiting()
            };
            if wake_now && let Some(wake) = wake {
                wake();
            }
        });
        if spawned.is_ok() {
            self.running.insert(cwd.to_owned(), Read { since, late });
        }
        spawned.is_ok()
    }

    /// No pass waits for this read any more: whichever of this and its answer comes second makes
    /// sure a sync collects the answer, waking the writer now or when the running sync finishes.
    fn give_up(&self, read: &Read) {
        let wake_now = {
            let mut collecting = lock(&self.collecting);
            let answered = read.late.compare_exchange(RUNNING, GAVE_UP, Ordering::SeqCst, Ordering::SeqCst);
            answered == Err(ANSWERED) && collecting.waiting()
        };
        if wake_now && let Some(wake) = &self.wake {
            wake();
        }
    }

    fn collect(&mut self) {
        let collecting = Arc::clone(&self.collecting);
        let mut collecting = lock(&collecting);
        while let Ok(answer) = self.answers.try_recv() {
            self.accept(answer);
        }
        collecting.missed = false;
    }

    fn accept(&mut self, (cwd, seen): Answer) {
        self.running.remove(&cwd);
        self.arrived.insert(cwd, seen);
    }

    fn answer(&mut self, wanted: &[String]) -> HashMap<String, Observation> {
        let now = Instant::now();
        let mut known = HashMap::new();
        let mut stalled = false;
        for cwd in wanted {
            if let Some(seen) = self.arrived.remove(cwd) {
                known.insert(cwd.clone(), seen);
                continue;
            }
            let Some(read) = self.running.get(cwd) else { continue };
            self.give_up(read);
            if now.duration_since(read.since) >= DEADLINE {
                // Its read still holds a worker, so the directory gets no other one before it
                // answers, and the backoff starts again from each verdict.
                if self.retry_after.get(cwd).is_none_or(|at| *at <= now) {
                    self.retry_after.insert(cwd.clone(), now + BACKOFF);
                    stalled = true;
                }
                known.insert(cwd.clone(), unreadable(cwd));
            }
        }
        if stalled {
            record(Event::GroupingReadTimedOut);
        }
        known
    }
}

#[cfg(test)]
impl Probes {
    /// Waits until a worker answers, as a later pass would find that answer waiting.
    fn wait_for_answer(&mut self) {
        let answer = self.answers.recv_timeout(Duration::from_secs(10)).expect("a worker answers");
        self.accept(answer);
    }

    /// What the current sync or edit has spent waiting for reads.
    fn waited(&self) -> Duration {
        self.waited
    }

    /// As if every backoff had run out.
    fn backoff_elapsed(&mut self) {
        self.retry_after.clear();
    }
}

fn read(cwd: &Path, cx: &Context) -> Observation {
    let readable = |path: &Path| cx.folders.observable(path);
    if cx.git_dirs {
        let key = cwd.to_string_lossy();
        return crate::scratch::observe_git_dir(
            Path::new(key.strip_prefix(GIT_DIR).unwrap_or(&key)),
            &readable,
        );
    }
    project::observe_with(cwd, &cx.host, &cx.markers, &readable)
}

/// A read that did not finish: the directory cannot be read for now. Unresolved like any failed
/// read, it never confirms or changes a project identity.
fn unreadable(cwd: &str) -> Observation {
    Observation {
        cwd: cwd.to_owned(),
        status: ObservationStatus::Missing,
        levels: Vec::new(),
        issue: Some(GroupingIssue { reason: GroupingReason::ReadFailed, path: cwd.to_owned() }),
        needs_recheck: false,
    }
}

/// Only a complete resolved observation is final; the others are observed again (ADR-0001 §7).
fn settled(observation: &Observation) -> bool {
    observation.status == ObservationStatus::Resolved && !observation.needs_recheck
}

impl Engine {
    /// Has a directory read that answers after its grouping pass gave up on it call `wake`, so
    /// the writer applies the answer with a sync now rather than at the periodic one.
    pub(crate) fn wake_on_late_reads(&mut self, wake: impl Fn() + Send + Sync + 'static) {
        self.project_probes.wake = Some(Arc::new(wake));
    }

    /// Reads each of `cwds` on the workers, within what the current sync or edit may still wait,
    /// and returns what is known now without recording it. A directory whose read has not
    /// answered is left out.
    pub(crate) fn read_directories(
        &mut self,
        cwds: &[String],
        git_dirs: bool,
    ) -> Result<HashMap<String, Observation>, EngineError> {
        let markers = catch_source::project_markers(&self.adapters);
        let folders = Folders::read(self.store.reader(), &self.host)?;
        let cx = Context { host: self.host.clone(), markers, folders, git_dirs };
        if !git_dirs {
            return Ok(self.project_probes.round(cwds, cx));
        }
        // A Git directory read answers something else than a working directory read of the same
        // path, so it is kept apart from those reads, running or answered.
        let keys: Vec<String> = cwds.iter().map(|dir| format!("{GIT_DIR}{dir}")).collect();
        let known = self.project_probes.round(&keys, cx);
        Ok(known
            .into_iter()
            .filter_map(|(key, seen)| Some((key.strip_prefix(GIT_DIR)?.to_owned(), seen)))
            .collect())
    }

    /// Adds an observation of each directory in `cwds` to `seen`: the stored one when it is final,
    /// otherwise what reading the directory again found. Returns the directories still being read
    /// that have no observation yet, whose conversations a later pass groups again.
    pub(crate) fn observe_directories<'a>(
        &mut self,
        seen: &mut HashMap<String, Observation>,
        cwds: impl IntoIterator<Item = &'a String>,
    ) -> Result<Vec<String>, EngineError> {
        let mut asked = HashSet::new();
        let mut wanted = Vec::new();
        for cwd in cwds {
            if seen.contains_key(cwd) || !asked.insert(cwd) {
                continue;
            }
            match self.store.reader().observation(cwd)? {
                Some(stored) if settled(&stored) => {
                    seen.insert(cwd.clone(), stored);
                }
                _ => wanted.push(cwd.clone()),
            }
        }
        if wanted.is_empty() {
            return Ok(Vec::new());
        }
        let markers = catch_source::project_markers(&self.adapters);
        let folders = Folders::read(self.store.reader(), &self.host)?;
        let cx = Context { host: self.host.clone(), markers: markers.clone(), folders, git_dirs: false };
        let mut known = self.project_probes.round(&wanted, cx);
        let mut deferred = Vec::new();
        for cwd in wanted {
            // Recording a sibling's complete read can have resolved this directory as well.
            let stored = self.store.reader().observation(&cwd)?;
            let observation = match (known.remove(&cwd), stored) {
                (_, Some(stored)) if settled(&stored) => stored,
                (Some(fresh), stored) => self.record_observation(fresh, stored.as_ref(), &markers)?,
                (None, Some(stored)) => stored,
                (None, None) => {
                    deferred.push(cwd);
                    continue;
                }
            };
            seen.insert(cwd, observation);
        }
        Ok(deferred)
    }
}
