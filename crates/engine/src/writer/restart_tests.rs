//! A panic in the writer's thread outside the adapters, which quarantine catches, restarts the
//! writer; panics that keep coming stop it until the user retries, and quitting never waits.

use std::collections::{BTreeMap, VecDeque};
use std::path::Path;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use catch_domain::{Changes, ChatRunEnd, ChatRunEvent, SyncFailure, SyncState, WriteRefusal};
use catch_source::SourceAdapter;
use catch_store::Writer;

use super::restart::RESTARTS;
use super::{BackgroundWriter, Shell};
use crate::SyncReport;

/// An app that hears each sync finish and panics at those `plan` marks, as a step of the sync
/// would whose data makes it panic; syncs after the plan get through.
struct Panicking {
    plan: Mutex<VecDeque<bool>>,
    panicked: AtomicU32,
    synced: AtomicU32,
    /// Before its next panic, says it is in the sync and waits until told to go on.
    paused: Mutex<Option<(Sender<()>, Receiver<()>)>>,
}

impl Panicking {
    fn plan(plan: &[bool]) -> Arc<Self> {
        let plan = Mutex::new(plan.iter().copied().collect());
        Arc::new(Self {
            plan,
            panicked: AtomicU32::new(0),
            synced: AtomicU32::new(0),
            paused: Mutex::default(),
        })
    }

    /// Makes the next panic wait inside the sync: the first channel hears it is there, and it
    /// panics once the second sends.
    fn pause_before_panic(&self) -> (Receiver<()>, Sender<()>) {
        let (entered, inside) = channel();
        let (go, wait) = channel();
        *self.paused.lock().unwrap() = Some((entered, wait));
        (inside, go)
    }

    fn times(panics: u32) -> Arc<Self> {
        Self::plan(&vec![true; panics as usize])
    }

    fn panicked(&self) -> u32 {
        self.panicked.load(Ordering::SeqCst)
    }
}

impl Shell for Arc<Panicking> {
    fn configure(&self, _: &BTreeMap<String, String>) -> Arc<[SourceAdapter]> {
        Vec::new().into()
    }

    fn changed(&self, _: Changes) {}

    fn synced(&self, _: &SyncReport) {
        let panics = self.plan.lock().unwrap().pop_front().unwrap_or(false);
        if panics {
            if let Some((entered, wait)) = self.paused.lock().unwrap().take() {
                entered.send(()).unwrap();
                wait.recv().unwrap();
            }
            self.panicked.fetch_add(1, Ordering::SeqCst);
            panic!("a sync step panicked");
        }
        self.synced.fetch_add(1, Ordering::SeqCst);
    }
}

/// A started writer over `data` that waits `backoff` before its first restart, and for which any
/// run that finished a sync starts the count of restarts again.
fn started(data: &Path, shell: &Arc<Panicking>, backoff: Duration) -> Arc<BackgroundWriter> {
    started_stable_after(data, shell, backoff, Duration::ZERO)
}

/// A started writer whose runs that finished a sync start the count again only after `stable`.
fn started_stable_after(
    data: &Path,
    shell: &Arc<Panicking>,
    backoff: Duration,
    stable: Duration,
) -> Arc<BackgroundWriter> {
    let host = crate::test_support::host(data);
    let (mut writer, wakes) = BackgroundWriter::new(data.into(), host, Vec::new().into());
    writer.restart_backoff = backoff;
    writer.restart_stable = stable;
    let writer = Arc::new(writer);
    writer.start(wakes, Arc::clone(shell));
    writer
}

/// Waits until `done`, failing after ten seconds with the state the writer showed.
fn wait_until(writer: &BackgroundWriter, done: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !done() {
        assert!(Instant::now() < deadline, "still {:?}", writer.state());
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// When the stored turn of `session_id` ended and how, if it is stored.
fn stored(writer: &BackgroundWriter, session_id: &str) -> Option<(Option<i64>, Option<ChatRunEnd>)> {
    let runs = writer.read(catch_store::Reader::chat_runs).unwrap();
    runs.into_iter().find(|run| run.session_id == session_id).map(|run| (run.ended_at, run.end))
}

fn synced(writer: &BackgroundWriter) -> bool {
    matches!(writer.state(), SyncState::Synced { .. })
}

/// Quits as the app does and requires the writer to confirm it let go of the data.
fn quit(writer: &BackgroundWriter, data: &Path) {
    writer.request_shutdown().wait(Instant::now() + Duration::from_secs(5)).unwrap();
    drop(Writer::open(data).expect("the writer lock is free once quitting is confirmed"));
}

#[test]
fn a_writer_that_panicked_starts_again_and_syncs() {
    let data = tempfile::tempdir().unwrap();
    let shell = Panicking::times(1);
    let writer = started(data.path(), &shell, Duration::from_millis(5));
    wait_until(&writer, || synced(&writer));
    assert_eq!(shell.panicked(), 1);
    assert_eq!(shell.synced.load(Ordering::SeqCst), 1);
    // The engine that panicked let go of the writer lock, so the one after it opened the store.
    writer.write(|edit| edit.exclude_dir(Path::new("/excluded"))).unwrap().wait().unwrap();
    quit(&writer, data.path());
}

#[test]
fn panics_that_keep_coming_stop_the_writer_until_the_user_retries() {
    let data = tempfile::tempdir().unwrap();
    let shell = Panicking::times(1 + RESTARTS);
    let writer = started(data.path(), &shell, Duration::from_millis(5));
    wait_until(&writer, || matches!(writer.state(), SyncState::Failed { .. }));
    assert_eq!(
        writer.state(),
        SyncState::Failed { reason: SyncFailure::Stopped, retryable: true, recovery: None }
    );
    assert_eq!(shell.panicked(), 1 + RESTARTS);
    // A change waits for the retry the failure offers, not for Catch to reopen.
    assert_eq!(writer.write(|_| Ok(())).err(), Some(WriteRefusal::SyncPaused));
    writer.request_retry();
    wait_until(&writer, || synced(&writer));
    assert_eq!(shell.panicked(), 1 + RESTARTS, "the retry's own attempt got through");
    quit(&writer, data.path());
}

#[test]
fn a_panic_after_a_sync_got_through_starts_the_count_of_restarts_again() {
    let data = tempfile::tempdir().unwrap();
    let mut plan = vec![true, false];
    plan.extend(std::iter::repeat_n(true, RESTARTS as usize));
    let shell = Panicking::plan(&plan);
    let writer = started(data.path(), &shell, Duration::from_millis(5));
    wait_until(&writer, || synced(&writer) && shell.synced.load(Ordering::SeqCst) == 1);
    writer.request_rescan();
    wait_until(&writer, || synced(&writer) && shell.synced.load(Ordering::SeqCst) == 2);
    assert_eq!(shell.panicked(), 1 + RESTARTS);
    quit(&writer, data.path());
}

#[test]
fn a_panic_that_follows_the_first_sync_of_every_run_still_stops_the_writer() {
    let data = tempfile::tempdir().unwrap();
    // Each run's first sync gets through and its next one panics, as data a later step trips on.
    let plan: Vec<bool> = (0..=RESTARTS).flat_map(|_| [false, true]).collect();
    let shell = Panicking::plan(&plan);
    let writer =
        started_stable_after(data.path(), &shell, Duration::from_millis(5), Duration::from_secs(3600));
    for run in 1..=RESTARTS + 1 {
        wait_until(&writer, || synced(&writer) && shell.synced.load(Ordering::SeqCst) == run);
        writer.request_rescan();
        wait_until(&writer, || shell.panicked() == run);
    }
    wait_until(&writer, || matches!(writer.state(), SyncState::Failed { .. }));
    assert_eq!(
        writer.state(),
        SyncState::Failed { reason: SyncFailure::Stopped, retryable: true, recovery: None }
    );
    quit(&writer, data.path());
}

#[test]
fn a_turn_this_launch_started_still_runs_after_the_writer_starts_again() {
    let data = tempfile::tempdir().unwrap();
    let shell = Panicking::plan(&[false, true]);
    let writer = started(data.path(), &shell, Duration::from_millis(5));
    wait_until(&writer, || synced(&writer));
    // A clock set back since launch: which launch a turn belongs to does not follow its time.
    let at = 1;
    let event = ChatRunEvent::Started { agent: "codex".into(), session_id: "running".into(), at };
    writer.record_chat_run(event).unwrap();
    wait_until(&writer, || stored(&writer, "running").is_some());
    writer.request_rescan();
    wait_until(&writer, || shell.panicked() == 1);
    // Changes are refused until the writer that started again takes them.
    wait_until(&writer, || writer.write(|_| Ok(())).is_ok_and(|written| written.wait().is_ok()));
    let runs = writer.read(catch_store::Reader::chat_runs).unwrap();
    let run = runs.iter().find(|run| run.session_id == "running").unwrap();
    // The app's chat still runs the turn and records its end, which a quit ending would refuse.
    assert_eq!((run.ended_at, &run.end), (None, &None), "the restart ended a turn of this launch");
    quit(&writer, data.path());
}

#[test]
fn an_ending_the_writer_could_not_take_is_written_once_it_starts_again() {
    let data = tempfile::tempdir().unwrap();
    let shell = Panicking::plan(&[false, true]);
    // Long enough that the ending below arrives while the writer waits to start again.
    let writer = started(data.path(), &shell, Duration::from_millis(500));
    wait_until(&writer, || synced(&writer));
    let (agent, session_id) = ("codex".to_owned(), "finished".to_owned());
    let start = ChatRunEvent::Started { agent: agent.clone(), session_id: session_id.clone(), at: 10 };
    writer.record_chat_run(start).unwrap();
    wait_until(&writer, || stored(&writer, "finished").is_some());
    writer.request_rescan();
    wait_until(&writer, || shell.panicked() == 1);
    let end = ChatRunEnd::Completed;
    let ended = ChatRunEvent::Ended { agent, session_id, at: 20, end: end.clone() };
    assert!(writer.record_chat_run(ended).is_ok(), "an ending waits for the writer");
    wait_until(&writer, || writer.write(|_| Ok(())).is_ok_and(|written| written.wait().is_ok()));
    let runs = writer.read(catch_store::Reader::chat_runs).unwrap();
    let run = runs.iter().find(|run| run.session_id == "finished").unwrap();
    assert_eq!((run.ended_at, &run.end), (Some(20), &Some(end)), "the turn keeps how it ended");
    quit(&writer, data.path());
}

#[test]
fn a_start_the_writer_accepted_before_it_panicked_is_written_after_it_starts_again() {
    let data = tempfile::tempdir().unwrap();
    let shell = Panicking::plan(&[false, true]);
    let writer = started(data.path(), &shell, Duration::from_millis(5));
    wait_until(&writer, || synced(&writer));
    let (inside, go) = shell.pause_before_panic();
    writer.request_rescan();
    inside.recv_timeout(Duration::from_secs(5)).unwrap();
    // Taken while the writer syncs, so it waits behind the sync that panics.
    let start = ChatRunEvent::Started { agent: "codex".into(), session_id: "new".into(), at: 10 };
    writer.record_chat_run(start).unwrap();
    go.send(()).unwrap();
    wait_until(&writer, || shell.panicked() == 1);
    wait_until(&writer, || writer.write(|_| Ok(())).is_ok_and(|written| written.wait().is_ok()));
    let end = ChatRunEnd::Completed;
    let ended =
        ChatRunEvent::Ended { agent: "codex".into(), session_id: "new".into(), at: 20, end: end.clone() };
    writer.record_chat_run(ended).unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while stored(&writer, "new").is_none_or(|(ended_at, _)| ended_at.is_none()) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(stored(&writer, "new"), Some((Some(20), Some(end))), "the turn is stored");
    quit(&writer, data.path());
}

#[test]
fn quitting_while_the_writer_waits_to_start_again_is_confirmed_at_once() {
    let data = tempfile::tempdir().unwrap();
    let shell = Panicking::times(1);
    let writer = started(data.path(), &shell, Duration::from_secs(600));
    wait_until(&writer, || shell.panicked() == 1);
    quit(&writer, data.path());
    assert_eq!(
        writer.state(),
        SyncState::Failed { reason: SyncFailure::Stopping, retryable: false, recovery: None }
    );
}

#[test]
fn a_writer_that_stopped_after_its_restarts_is_not_stuck_on_a_step() {
    let data = tempfile::tempdir().unwrap();
    let shell = Panicking::times(1 + RESTARTS);
    let writer = started(data.path(), &shell, Duration::from_millis(5));
    wait_until(&writer, || matches!(writer.state(), SyncState::Failed { .. }));
    // However long the writer waits for the user's retry, its failure says what happened.
    for _ in 0..crate::steps::STALLED_AFTER {
        writer.steps.tick();
    }
    assert_eq!(writer.stall(), None);
    quit(&writer, data.path());
}
