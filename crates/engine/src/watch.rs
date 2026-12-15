//! Wakes the sync when an agent's files change (FR-05). A change only triggers `sync`, which finds
//! what changed by itself; periodic polling stays on beside it because Windows drops
//! `ReadDirectoryChangesW` events under load and macOS coalesces FSEvents (ADR-0001 §10). Polling
//! also finds every change while the files cannot be watched, which `SourceWatch::problem` reports.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::time::{Duration, Instant};

use notify::event::{EventKind, ModifyKind, RemoveKind};
use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};

/// A burst of writes is over once it has been quiet this long.
const SETTLE: Duration = Duration::from_millis(500);
/// An agent that keeps writing still gets synced this often, well inside FR-05's 5 seconds.
const MAX_DELAY: Duration = Duration::from_secs(2);

#[derive(Debug, thiserror::Error)]
pub enum WatchError {
    #[error("could not start watching the agents' files: {0}")]
    Start(notify::Error),
    #[error("could not watch {}: {source}", path.display())]
    Path { path: PathBuf, source: notify::Error },
}

impl From<&WatchError> for catch_domain::WatchProblem {
    fn from(error: &WatchError) -> Self {
        match error {
            WatchError::Start(source) => Self::Start { detail: catch_domain::SystemText::of(source) },
            WatchError::Path { path, source } => Self::Path {
                path: path.to_string_lossy().into_owned(),
                detail: catch_domain::SystemText::of(source),
            },
        }
    }
}

/// Watches the adapters' roots for as long as it lives.
pub struct SourceWatch {
    /// `None` while the system gives Catch no watcher; each refresh asks again.
    watcher: Option<RecommendedWatcher>,
    roots: Vec<PathBuf>,
    /// Events carry resolved paths (FSEvents reports `/private/var` for `/var`), so each root is
    /// matched both as given and with its existing part resolved.
    matched: Vec<PathBuf>,
    /// Each root and its parent once it exists, otherwise its nearest existing ancestor, which
    /// tells when the root appears.
    watching: BTreeMap<PathBuf, RecursiveMode>,
    /// Feeds the debouncer as an event would; the watcher's handler sends through a clone of it.
    wake: Sender<()>,
    debounce: Option<std::thread::JoinHandle<()>>,
    /// Set when a root or its ancestor was removed or renamed, or events may have been lost: a
    /// watch stays on the directory it was given, or is dropped with it, while `watching` still
    /// lists its path, so every watch is installed again.
    rearm: Arc<AtomicBool>,
    /// Why the last refresh left some changes to polling.
    problem: Option<WatchError>,
}

impl Drop for SourceWatch {
    fn drop(&mut self) {
        // Stop the native producer before disconnecting and joining its debouncer.
        drop(self.watcher.take());
        let (disconnected, _) = channel();
        drop(std::mem::replace(&mut self.wake, disconnected));
        if let Some(thread) = self.debounce.take() {
            let _ = thread.join();
        }
    }
}

impl std::fmt::Debug for SourceWatch {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SourceWatch")
            .field("watching", &self.watching)
            .field("problem", &self.problem)
            .finish_non_exhaustive()
    }
}

impl SourceWatch {
    /// Calls `on_change`, from a thread of its own, each time a burst of changes under `roots`
    /// has settled. What cannot be watched yet is tried again at each refresh.
    pub fn start(roots: Vec<PathBuf>, on_change: impl Fn() + Send + 'static) -> Self {
        for root in &roots {
            catch_source::assert_test_source_watch(root);
        }
        let matched = roots.iter().flat_map(|root| [root.clone(), resolved(root)]).collect();
        let (wake, received) = channel();
        let debounce = std::thread::spawn(move || debounce(&received, &on_change));
        let mut watch = Self {
            watcher: None,
            roots,
            matched,
            watching: BTreeMap::new(),
            wake,
            debounce: Some(debounce),
            rearm: Arc::default(),
            problem: None,
        };
        // The first sync reads everything there is, so the first watches need no sync of their own.
        watch.install();
        watch
    }

    /// Moves each watch onto its root once the root exists, and tries again what could not be
    /// watched. Call it after every sync: the change that created a root is what woke that sync.
    /// Files written there between that sync's read and the new watch raised no event, so a new
    /// watch wakes the sync once more.
    pub fn refresh(&mut self) {
        if self.install() {
            let _ = self.wake.send(());
        }
    }

    /// Why changes are left to the periodic sync since the last refresh, if any are.
    pub fn problem(&self) -> Option<&WatchError> {
        self.problem.as_ref()
    }

    /// Installs the watches `wanted` asks for and drops the others; whether a path not watched
    /// before is watched now.
    fn install(&mut self) -> bool {
        for root in &self.roots {
            catch_source::assert_test_source_watch(root);
        }
        let mut watcher = match self.watcher.take() {
            Some(watcher) => watcher,
            None => {
                let mut config = Config::default();
                // Watcher backends may traverse nested links without passing through our guard.
                if catch_source::TEST_ISOLATION_ENABLED {
                    config = config.with_follow_symlinks(false);
                }
                match RecommendedWatcher::new(forward(&self.matched, &self.wake, &self.rearm), config) {
                    Ok(watcher) => watcher,
                    Err(err) => {
                        self.problem = Some(WatchError::Start(err));
                        return false;
                    }
                }
            }
        };
        if self.rearm.swap(false, Ordering::SeqCst) {
            for path in std::mem::take(&mut self.watching).into_keys() {
                let _ = watcher.unwatch(&path);
            }
        }
        let wanted = wanted(&self.roots);
        let stale: Vec<PathBuf> = self
            .watching
            .iter()
            .filter(|&(path, mode)| wanted.get(path) != Some(mode))
            .map(|(path, _)| path.clone())
            .collect();
        for path in stale {
            let _ = watcher.unwatch(&path);
            self.watching.remove(&path);
        }
        let mut added = false;
        let mut problem = None;
        for (path, mode) in wanted {
            if self.watching.contains_key(&path) {
                continue;
            }
            match watcher.watch(&path, mode) {
                Ok(()) => {
                    self.watching.insert(path, mode);
                    added = true;
                }
                // Removed since `wanted` looked: the next refresh no longer wants it.
                Err(_) if !path.is_dir() => {}
                Err(source) => {
                    problem.get_or_insert(WatchError::Path { path, source });
                }
            }
        }
        self.watcher = Some(watcher);
        self.problem = problem;
        added
    }
}

/// The watcher's handler: wakes the debouncer for changes under `roots`, and has every watch
/// installed again when one may have been dropped.
fn forward(
    roots: &[PathBuf],
    wake: &Sender<()>,
    rearm: &Arc<AtomicBool>,
) -> impl FnMut(notify::Result<Event>) + Send + 'static {
    let (roots, wake, lost) = (roots.to_vec(), wake.clone(), Arc::clone(rearm));
    move |result: notify::Result<Event>| {
        let changed = match &result {
            Ok(event) => {
                if may_drop_watches(event, &roots) {
                    lost.store(true, Ordering::SeqCst);
                }
                is_change_under(event, &roots)
            }
            // An error can mean lost events or a dropped watch, such as an overflowing queue:
            // watch again and sync to be safe.
            Err(_) => {
                lost.store(true, Ordering::SeqCst);
                true
            }
        };
        if changed {
            let _ = wake.send(());
        }
    }
}

/// What to watch for `roots`: an existing root recursively and its parent alone; a missing one
/// through its nearest existing ancestor alone, where its first missing directory will appear.
fn wanted(roots: &[PathBuf]) -> BTreeMap<PathBuf, RecursiveMode> {
    let mut wanted = BTreeMap::new();
    for root in roots {
        if root.is_dir() {
            wanted.insert(root.clone(), RecursiveMode::Recursive);
            // A watch is not told that its own directory was removed or renamed (Windows drops it
            // without an event); the parent's watch is, which is what re-arms the root's.
            if let Some(parent) = root.parent() {
                wanted.entry(parent.to_path_buf()).or_insert(RecursiveMode::NonRecursive);
            }
        } else if let Some(ancestor) = root.ancestors().skip(1).find(|dir| dir.is_dir()) {
            wanted.entry(ancestor.to_path_buf()).or_insert(RecursiveMode::NonRecursive);
        }
    }
    wanted
}

/// `path` with its longest existing part resolved through symbolic links.
fn resolved(path: &Path) -> PathBuf {
    for existing in path.ancestors() {
        if let Ok(real) = existing.canonicalize() {
            let rest = path.strip_prefix(existing).unwrap_or(Path::new(""));
            return real.join(rest);
        }
    }
    path.to_path_buf()
}

/// Whether `event` may mean new or appended session files under one of `roots`. Reads are not
/// changes, so the sync's own reads never wake it again.
fn is_change_under(event: &Event, roots: &[PathBuf]) -> bool {
    if event.need_rescan() {
        return true;
    }
    let changed = match event.kind {
        EventKind::Create(_) | EventKind::Remove(_) | EventKind::Any => true,
        EventKind::Modify(kind) => !matches!(kind, ModifyKind::Metadata(_)),
        EventKind::Access(_) | EventKind::Other => false,
    };
    // Under a root, or on the way to one that does not exist yet.
    changed
        && event
            .paths
            .iter()
            .any(|path| roots.iter().any(|root| path.starts_with(root) || root.starts_with(path)))
}

/// Whether `event` removes, renames or replaces a root or one of its ancestors, the only
/// directories ever watched, or says events were lost, which may have hidden such a change.
fn may_drop_watches(event: &Event, roots: &[PathBuf]) -> bool {
    event.need_rescan()
        || matches!(
            event.kind,
            EventKind::Remove(RemoveKind::Folder | RemoveKind::Any) | EventKind::Modify(ModifyKind::Name(_))
        ) && event.paths.iter().any(|path| roots.iter().any(|root| root.starts_with(path)))
}

/// Calls `on_change` once events have been quiet for `SETTLE`, or `MAX_DELAY` after the first one
/// while they keep coming. Ends when the watcher, and with it the sender, is dropped.
fn debounce(events: &Receiver<()>, on_change: &dyn Fn()) {
    while events.recv().is_ok() {
        let first = Instant::now();
        loop {
            let left = MAX_DELAY.saturating_sub(first.elapsed());
            if left.is_zero() {
                break;
            }
            match events.recv_timeout(SETTLE.min(left)) {
                Ok(()) => {}
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
        on_change();
    }
}

#[cfg(test)]
#[path = "watch_file_tests.rs"]
mod file_tests;

#[cfg(test)]
mod tests {
    #[cfg(unix)]
    #[test]
    fn protected_link_probe() {
        let Some(root) = std::env::var_os("CATCH_TEST_WATCH_PROBE") else { return };
        let root = std::path::PathBuf::from(root);
        let mut watch = super::SourceWatch::start(vec![root.clone()], || {});
        let private = std::env::var_os("CATCH_TEST_DENIED_SOURCE_DIR").unwrap();
        std::os::unix::fs::symlink(private, &root).unwrap();
        watch.refresh();
    }

    #[cfg(unix)]
    #[test]
    fn refresh_rejects_a_missing_root_replaced_by_a_protected_link() {
        let dir = tempfile::tempdir().unwrap();
        let private = tempfile::tempdir().unwrap();
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "watch::tests::protected_link_probe", "--nocapture"])
            .env("CATCH_TEST_WATCH_PROBE", dir.path().join("missing"))
            .env("CATCH_TEST_DENIED_SOURCE_DIR", private.path())
            .status()
            .unwrap();
        assert_eq!(status.code(), Some(86));
    }

    use std::fs::{self, OpenOptions};
    use std::io::Write;

    use notify::event::{AccessKind, CreateKind, DataChange, Flag, MetadataKind, RenameMode};

    use super::*;

    fn event(kind: EventKind, path: &str) -> Event {
        Event::new(kind).add_path(PathBuf::from(path))
    }

    #[test]
    fn dropping_a_watch_waits_for_its_last_callback_to_finish() {
        let (entered, entering) = channel();
        let (release, released) = channel();
        let watch = SourceWatch::start(Vec::new(), move || {
            let _ = entered.send(());
            let _ = released.recv();
        });
        watch.wake.send(()).unwrap();
        entering.recv_timeout(Duration::from_secs(5)).unwrap();
        let (stopped, stopping) = channel();
        let worker = std::thread::spawn(move || {
            drop(watch);
            stopped.send(()).unwrap();
        });
        let premature = stopping.recv_timeout(Duration::from_millis(50)).is_ok();
        release.send(()).unwrap();
        worker.join().unwrap();
        assert!(!premature, "watcher completion must include its callback thread");
        stopping.recv_timeout(Duration::from_secs(1)).unwrap();
    }

    #[test]
    fn only_changes_under_a_root_or_on_the_way_to_it_count() {
        let roots = [PathBuf::from("/home/u/.claude/projects")];
        let appended = EventKind::Modify(ModifyKind::Data(DataChange::Content));
        assert!(is_change_under(&event(appended, "/home/u/.claude/projects/p/s.jsonl"), &roots));
        assert!(is_change_under(&event(EventKind::Create(CreateKind::Folder), "/home/u/.claude"), &roots));
        assert!(!is_change_under(&event(appended, "/home/u/.zsh_history"), &roots));
        // The sync reads every file it syncs; those reads must not start another sync.
        let read = EventKind::Access(AccessKind::Any);
        assert!(!is_change_under(&event(read, "/home/u/.claude/projects/p/s.jsonl"), &roots));
        let touched = EventKind::Modify(ModifyKind::Metadata(MetadataKind::AccessTime));
        assert!(!is_change_under(&event(touched, "/home/u/.claude/projects/p/s.jsonl"), &roots));
    }

    #[test]
    fn removing_or_renaming_a_root_or_its_ancestor_rearms_the_watches() {
        let roots = [PathBuf::from("/home/u/.claude/projects")];
        let renamed = EventKind::Modify(ModifyKind::Name(RenameMode::From));
        assert!(may_drop_watches(&event(renamed, "/home/u/.claude/projects"), &roots));
        assert!(may_drop_watches(&event(EventKind::Remove(RemoveKind::Any), "/home/u/.claude"), &roots));
        // Sessions and settings come and go under and beside the root without touching its watch.
        assert!(!may_drop_watches(&event(renamed, "/home/u/.claude/settings.json"), &roots));
        let removed = EventKind::Remove(RemoveKind::Folder);
        assert!(!may_drop_watches(&event(removed, "/home/u/.claude/projects/p"), &roots));
    }

    #[test]
    fn lost_events_rearm_the_watches() {
        // The lost events may have removed and recreated a root, leaving its watch on the old one.
        let roots = [PathBuf::from("/home/u/.claude/projects")];
        let rescan = Event::new(EventKind::Other).set_flag(Flag::Rescan);
        assert!(may_drop_watches(&rescan, &roots));
        assert!(is_change_under(&rescan, &roots));
    }

    #[test]
    fn a_missing_root_is_watched_through_its_nearest_existing_ancestor() {
        let dir = tempfile::tempdir().expect("a temporary directory");
        let root = dir.path().join("config/projects");
        assert_eq!(
            wanted(std::slice::from_ref(&root)),
            BTreeMap::from([(dir.path().to_path_buf(), RecursiveMode::NonRecursive)])
        );
        fs::create_dir_all(&root).expect("the root can be created");
        assert_eq!(
            wanted(std::slice::from_ref(&root)),
            BTreeMap::from([
                (dir.path().join("config"), RecursiveMode::NonRecursive),
                (root, RecursiveMode::Recursive),
            ])
        );
    }

    #[test]
    fn a_burst_of_events_wakes_the_sync_once() {
        let (events, received) = channel();
        let (woken, wakes) = channel();
        let thread = std::thread::spawn(move || {
            debounce(&received, &move || woken.send(()).expect("the test listens"));
        });
        for _ in 0..5 {
            events.send(()).expect("the debouncer listens");
        }
        wakes.recv_timeout(MAX_DELAY * 2).expect("the burst wakes the sync");
        drop(events);
        thread.join().expect("the debouncer ends with its sender");
        assert!(wakes.try_recv().is_err(), "one burst, one wake");
    }

    fn wait_for_wake(wakes: &Receiver<()>) {
        wakes.recv_timeout(Duration::from_secs(10)).expect("a change under the root wakes the sync");
    }

    #[test]
    fn a_session_written_before_its_root_was_watched_still_wakes_the_sync() {
        let dir = tempfile::tempdir().expect("a temporary directory");
        let root = dir.path().join("config/projects");
        let (woken, wakes) = channel();
        let mut watch = SourceWatch::start(vec![root.clone()], move || {
            let _ = woken.send(());
        });
        // The agent creates its directories and a session before the next refresh.
        fs::create_dir_all(root.join("p")).expect("the agent creates its directories");
        fs::write(root.join("p/s.jsonl"), "{}\n").expect("a session file is written");
        while wakes.recv_timeout(SETTLE * 2).is_ok() {}

        watch.refresh();
        wait_for_wake(&wakes);
    }

    #[test]
    fn a_root_replaced_at_the_same_path_is_watched_again() {
        let dir = tempfile::tempdir().expect("a temporary directory");
        let root = dir.path().join("projects");
        fs::create_dir_all(&root).expect("the root exists");
        let (woken, wakes) = channel();
        let mut watch = SourceWatch::start(vec![root.clone()], move || {
            let _ = woken.send(());
        });
        assert!(watch.problem().is_none(), "{:?}", watch.problem());

        fs::remove_dir_all(&root).expect("the root is removed");
        fs::create_dir_all(&root).expect("and created again");
        wait_for_wake(&wakes);
        watch.refresh();
        while wakes.recv_timeout(SETTLE * 2).is_ok() {}

        fs::write(root.join("s.jsonl"), "{}\n").expect("a session file is written");
        wait_for_wake(&wakes);
    }

    #[test]
    fn appending_to_a_session_in_a_root_created_later_wakes_the_sync() {
        let dir = tempfile::tempdir().expect("a temporary directory");
        let root = dir.path().join("config/projects");
        let (woken, wakes) = channel();
        let mut watch = SourceWatch::start(vec![root.clone()], move || {
            let _ = woken.send(());
        });

        fs::create_dir_all(dir.path().join("config")).expect("the agent creates its directory");
        wait_for_wake(&wakes);
        watch.refresh();
        fs::create_dir_all(root.join("p")).expect("the agent creates a project directory");
        wait_for_wake(&wakes);
        watch.refresh();
        while wakes.recv_timeout(SETTLE * 2).is_ok() {}

        let session = root.join("p/s.jsonl");
        fs::write(&session, "{}\n").expect("a session file is written");
        wait_for_wake(&wakes);
        while wakes.recv_timeout(SETTLE * 2).is_ok() {}
        OpenOptions::new()
            .append(true)
            .open(&session)
            .and_then(|mut f| f.write_all(b"{}\n"))
            .expect("a record is appended");
        wait_for_wake(&wakes);
    }
}
