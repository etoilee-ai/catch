use catch_domain::SystemText;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use catch_domain::{AgentId, Changes, HostEnv, SyncFailure, SyncState, Unread, WriteRefusal};
use catch_source::SourceAdapter;
use catch_store::{StoreError, Writer};

use super::run::Loop;
use super::status::completed;
use super::wakes::{Wake, ring};
use super::*;
use crate::{Edit, Engine, EngineError, ReadFailure, SyncReport};

#[test]
fn mixed_read_failures_keep_both_access_and_isolation_recovery_advice() {
    let failures = vec![
        ReadFailure {
            agent: AgentId("codex".into()),
            logical_path: "/sessions".into(),
            path: "/sessions".into(),
            problem: catch_domain::ReadProblem::System { detail: SystemText::verbatim("permission denied") },
            permission_denied: true,
        },
        ReadFailure {
            agent: AgentId("codex".into()),
            logical_path: "/bad.jsonl".into(),
            path: "/bad.jsonl".into(),
            permission_denied: false,
            problem: catch_domain::ReadProblem::Isolated {
                reason: catch_domain::QuarantineReason::ParserPanic,
            },
        },
    ];
    let report = SyncReport { failures, ..Default::default() };
    let SyncState::SyncedWithErrors { unread, .. } = completed(&report) else {
        panic!("partially imported sources must keep their recovery advice");
    };
    assert_eq!(
        unread.problem,
        catch_domain::ReadProblem::System { detail: SystemText::verbatim("permission denied") },
        "the first failure was refused, not isolated"
    );
    assert!(unread.quarantined && unread.retried, "both isolation and access advice apply");
}

#[test]
fn source_read_failures_are_reported_with_the_finished_sync() {
    let failure = ReadFailure {
        permission_denied: true,
        agent: AgentId("claude-code".into()),
        logical_path: PathBuf::from("projects"),
        path: PathBuf::from("projects"),
        problem: catch_domain::ReadProblem::System { detail: SystemText::verbatim("Permission denied") },
    };
    let report = SyncReport { files_read: 1, failures: vec![failure.clone(), failure], ..Default::default() };

    let SyncState::SyncedWithErrors { unread, .. } = completed(&report) else {
        panic!("a sync with read failures still finished");
    };
    assert_eq!(
        unread,
        Unread {
            path: "projects".into(),
            agent: "claude-code".into(),
            agents: vec!["claude-code".into()],
            problem: catch_domain::ReadProblem::System { detail: SystemText::verbatim("Permission denied") },
            count: 2,
            quarantined: false,
            retried: true,
        }
    );
    assert!(matches!(completed(&SyncReport::default()), SyncState::Synced { .. }));
}

#[test]
fn unreadable_sources_name_every_agent_beside_the_count_of_all_their_failures() {
    let failure = |agent: &str, path: &str| ReadFailure {
        permission_denied: true,
        agent: AgentId(agent.into()),
        logical_path: PathBuf::from(path),
        path: PathBuf::from(path),
        problem: catch_domain::ReadProblem::System { detail: SystemText::verbatim("Permission denied") },
    };
    let failures = vec![failure("claude-code", "a"), failure("codex", "b"), failure("claude-code", "c")];
    let report = SyncReport { failures, ..Default::default() };
    let SyncState::SyncedWithErrors { unread, .. } = completed(&report) else {
        panic!("a sync with read failures still finished");
    };
    assert_eq!(unread.agent, "claude-code");
    assert_eq!(unread.agents, ["claude-code", "codex"]);
    assert_eq!(unread.count, 3);
}

#[test]
fn changes_wait_for_the_writer_in_order_and_are_refused_saying_why_without_it() {
    let host = crate::test_support::host(std::path::Path::new(""));
    let (writer, wakes) = BackgroundWriter::new(PathBuf::new(), host.clone(), Vec::new().into());
    *writer.state.lock().unwrap() = SyncState::WaitingForWriter;
    let refused = writer.submit(Changes::EDITS, |_| Ok(()), |_| {});
    assert_eq!(refused, Err(WriteRefusal::WriterBusy));

    let dir = tempfile::tempdir().unwrap();
    let mut engine = Engine::new(Writer::open(dir.path()).unwrap(), Vec::new(), host);
    let accepting = writer.accept_edits();
    let written = Arc::new(Mutex::new(Vec::new()));
    for change in [1, 2] {
        let written = Arc::clone(&written);
        let change = move |_: &mut Edit<'_>| {
            written.lock().unwrap().push(change);
            Ok(())
        };
        writer.submit(Changes::EDITS, change, |_| {}).unwrap();
    }
    assert_eq!(wakes.next(&SyncState::Synced { at: 1.0 }, Duration::ZERO), Some(Wake::Edited));
    assert_eq!(writer.run_edits(&mut engine).changes, Changes::EDITS);
    assert_eq!(*written.lock().unwrap(), [1, 2]);
    assert_eq!(writer.run_edits(&mut engine).changes, Changes::NONE, "each change is written once");

    let answer = writer.write(|_| Ok(())).unwrap();
    drop(accepting);
    assert!(
        matches!(answer.wait(), Err(WriteError::Refused(WriteRefusal::SyncStopped))),
        "a change queued when the thread ends is answered"
    );
    assert_eq!(writer.submit(Changes::EDITS, |_| Ok(()), |_| {}), Err(WriteRefusal::SyncStopped));
}

#[test]
fn edit_receipts_belong_to_the_batch_that_ran_them() {
    let dir = tempfile::tempdir().unwrap();
    let host = HostEnv { home: dir.path().into(), vars: Default::default() };
    let (writer, _) = BackgroundWriter::new(dir.path().into(), host.clone(), Vec::new().into());
    let _accepting = writer.accept_edits();
    let mut engine = Engine::new(Writer::open(dir.path()).unwrap(), Vec::new(), host);
    let first = writer.write_with_receipt(Some("first".into()), |_| Ok(())).unwrap();
    let coalesced = writer.write_with_receipt(Some("coalesced".into()), |_| Ok(())).unwrap();
    let batch = writer.run_edits(&mut engine);
    assert_eq!(batch.changes, Changes::EDITS);
    assert_eq!(batch.receipts, ["first", "coalesced"]);
    first.wait().unwrap();
    coalesced.wait().unwrap();

    let later = writer.write_with_receipt(Some("later".into()), |_| Ok(())).unwrap();
    assert_eq!(writer.run_edits(&mut engine).receipts, ["later"]);
    later.wait().unwrap();
    assert!(writer.run_edits(&mut engine).receipts.is_empty());
}

#[test]
fn a_change_is_refused_while_the_engine_is_fenced() {
    let dir = tempfile::tempdir().unwrap();
    let host = crate::test_support::host(dir.path());
    let (writer, _) = BackgroundWriter::new(dir.path().into(), host.clone(), Vec::new().into());
    let mut engine = Engine::new(Writer::open(dir.path()).unwrap(), Vec::new(), host);
    let damaged = dir.path().join("archive.db");
    // As a read or a sync that found the archive damaged reports it.
    assert!(!engine.recover_store_error(&StoreError::Damaged { path: damaged.clone() }).unwrap());
    assert_eq!(engine.damaged_store(), Some(damaged.as_path()));
    let _accepting = writer.accept_edits();
    let answer = writer.write(|edit| edit.exclude_dir(std::path::Path::new("/excluded"))).unwrap();
    writer.run_edits(&mut engine);
    assert!(
        matches!(answer.wait(), Err(WriteError::Failed(EngineError::Store(StoreError::Damaged { path }))) if path == damaged),
        "a fenced store takes no change"
    );
    assert_eq!(engine.reader().excluded_dirs().unwrap(), Vec::<String>::new());
}

#[test]
fn damage_a_change_runs_into_fences_the_engine() {
    let dir = tempfile::tempdir().unwrap();
    let host = crate::test_support::host(dir.path());
    let (writer, _) = BackgroundWriter::new(dir.path().into(), host.clone(), Vec::new().into());
    let mut engine = Engine::new(Writer::open(dir.path()).unwrap(), Vec::new(), host);
    let _accepting = writer.accept_edits();
    let damaged = dir.path().join("settings.db");
    let path = damaged.clone();
    let failed = writer.write(move |_| Err::<(), _>(StoreError::Damaged { path }.into())).unwrap();
    writer.run_edits(&mut engine);
    assert!(failed.wait().is_err());
    assert_eq!(engine.damaged_store(), Some(damaged.as_path()), "the next sync must not write over it");
}

#[test]
fn wakes_queued_during_an_attempt_start_the_next_one_only_when_they_have_work() {
    let host = crate::test_support::host(std::path::Path::new(""));
    let (writer, wakes) = BackgroundWriter::new(PathBuf::new(), host, Vec::new().into());
    let synced = SyncState::Synced { at: 1.0 };
    let still_failing =
        SyncState::failed(SyncFailure::from(&StoreError::Io(std::io::Error::other("disk full"))), true);
    let on_change = writer.on_change();

    on_change();
    assert_eq!(wakes.next(&synced, Duration::ZERO), Some(Wake::Changed));
    ring(&writer.flags.retry, &writer.bell);
    assert_eq!(wakes.next(&still_failing, Duration::ZERO), Some(Wake::Retry));
    ring(&writer.flags.retry, &writer.bell);
    assert_eq!(wakes.next(&synced, Duration::ZERO), None);
    // A retry the attempt answered fills the bell; a change after it still counts.
    ring(&writer.flags.retry, &writer.bell);
    on_change();
    assert_eq!(wakes.next(&synced, Duration::ZERO), Some(Wake::Changed));
    // A manual scan starts even if a successful read found nothing.
    writer.request_rescan();
    writer.request_rescan();
    assert_eq!(wakes.next(&synced, Duration::ZERO), Some(Wake::Retry));
    assert_eq!(wakes.next(&synced, Duration::ZERO), None);
}

/// An app that records the configurations the writer applied and what it heard changed, with how
/// many configurations it had applied when it heard each, and how many syncs it heard finish.
#[derive(Default)]
struct Recorded {
    configured: Mutex<Vec<BTreeMap<String, String>>>,
    changes: Mutex<Vec<Changes>>,
    configured_before: Mutex<Vec<usize>>,
    synced: Mutex<usize>,
}

impl Shell for Arc<Recorded> {
    fn configure(&self, directories: &BTreeMap<String, String>) -> Arc<[SourceAdapter]> {
        self.configured.lock().unwrap().push(directories.clone());
        Vec::new().into()
    }

    fn changed(&self, changes: Changes) {
        self.configured_before.lock().unwrap().push(self.configured.lock().unwrap().len());
        self.changes.lock().unwrap().push(changes);
    }

    fn synced(&self, _: &SyncReport) {
        *self.synced.lock().unwrap() += 1;
    }
}

#[test]
fn a_waiting_writer_applies_saved_sources_to_what_reads_without_it() {
    let data = tempfile::tempdir().unwrap();
    let mut held = Writer::open(data.path()).unwrap();
    held.set_source_directory("codex", Some("/elsewhere/codex")).unwrap();
    let host = crate::test_support::host(data.path());
    let (writer, wakes) = BackgroundWriter::new(data.path().into(), host, Vec::new().into());
    let shell = Arc::new(Recorded::default());
    // Closing ends the wait for the writer after its first look.
    std::thread::scope(|scope| {
        let (writer, shell) = (&writer, &shell);
        let opened = scope.spawn(move || Loop { writer, shell, wakes: &wakes }.run());
        while writer.state() != SyncState::WaitingForWriter {
            std::thread::yield_now();
        }
        writer.request_shutdown();
        assert_eq!(opened.join().unwrap(), None);
    });
    let saved = BTreeMap::from([("codex".to_owned(), "/elsewhere/codex".to_owned())]);
    assert_eq!(*shell.configured.lock().unwrap(), [saved]);
    drop(held);
}

#[test]
fn shutdown_drops_queued_edits_and_cannot_be_reopened_by_the_writer() {
    let (writer, wakes) = BackgroundWriter::new(PathBuf::new(), HostEnv::default(), Vec::new().into());
    let _accepting = writer.accept_edits();
    let answer = writer.write(|_| Ok(())).unwrap();
    writer.request_shutdown();
    assert!(
        matches!(answer.wait(), Err(WriteError::Refused(WriteRefusal::SyncStopped))),
        "waiting callers see stopped, never hang"
    );
    let _late_writer = writer.accept_edits();
    assert_eq!(writer.submit(Changes::EDITS, |_| Ok(()), |_| {}), Err(WriteRefusal::SyncStopped));
    assert!(writer.take_edits().is_empty());
    // Drain flags; shutdown must also bypass the idle wait after the bell was already consumed.
    wakes.next(&SyncState::Starting, Duration::ZERO);
    let start = std::time::Instant::now();
    wakes.next(&SyncState::Starting, Duration::from_secs(30));
    assert!(start.elapsed() < Duration::from_secs(1));
}

#[test]
fn shutdown_completes_only_after_the_writer_lock_is_released() {
    use catch_domain::shutdown::Shutdown;
    use std::time::Instant;

    let dir = tempfile::tempdir().unwrap();
    let writer = Writer::open(dir.path()).unwrap();
    let shutdown = Arc::new(Shutdown::default());
    let work = shutdown.admit().unwrap();
    shutdown.close();
    let thread = std::thread::spawn(move || {
        drop(writer);
        work.confirm();
    });
    shutdown.wait(Instant::now() + Duration::from_secs(5)).unwrap();
    let writer = Writer::open(dir.path()).expect("writer lock released before completion");
    drop(writer);
    thread.join().unwrap();
}

#[test]
fn the_app_hears_what_changed_from_whoever_wrote_it() {
    let data = tempfile::tempdir().unwrap();
    let host = crate::test_support::host(data.path());
    let (writer, wakes) = BackgroundWriter::new(data.path().into(), host, Vec::new().into());
    let shell = Arc::new(Recorded::default());
    let heard = |changes: Changes| shell.changes.lock().unwrap().contains(&changes);
    std::thread::scope(|scope| {
        let (writer, shell) = (&writer, &shell);
        let running = scope.spawn(move || Loop { writer, shell, wakes: &wakes }.run());
        while !matches!(writer.state(), SyncState::Synced { .. }) {
            std::thread::yield_now();
        }
        // Before the state that says so, so the app can count a launch's first sync (ADR-0009).
        assert!(*shell.synced.lock().unwrap() >= 1, "the app heard the sync finish");
        writer.write(|edit| edit.exclude_dir(std::path::Path::new("/excluded"))).unwrap().wait().unwrap();
        writer.submit(Changes::CHATS, |_| Ok(()), |_| {}).unwrap();
        while !heard(Changes::CHATS) {
            std::thread::yield_now();
        }
        writer.request_shutdown();
        assert_eq!(running.join().unwrap(), None);
    });
    let changes = shell.changes.lock().unwrap();
    assert_eq!(changes[0], Changes::DATA.and(Changes::EDITS).and(Changes::CHATS), "opening rereads all");
    assert!(changes.contains(&Changes::EDITS) && changes.contains(&Changes::CHATS));
    // Nothing to read: each sync announces its state and nothing it did not write.
    let syncs = changes.iter().filter(|changes| changes.sync);
    assert!(syncs.clone().count() >= 2);
    assert!(syncs.into_iter().all(|changes| *changes == Changes::SYNC), "{changes:?}");
}

// Windows refuses writes to the byte ranges SQLite locks in the files it holds open.
#[cfg(unix)]
#[test]
fn a_written_change_is_announced_even_when_reading_the_sources_after_it_fails() {
    let data = tempfile::tempdir().unwrap();
    let host = crate::test_support::host(data.path());
    let (writer, wakes) = BackgroundWriter::new(data.path().into(), host, Vec::new().into());
    let shell = Arc::new(Recorded::default());
    let dir = data.path().to_owned();
    std::thread::scope(|scope| {
        let (writer, shell) = (&writer, &shell);
        let running = scope.spawn(move || Loop { writer, shell, wakes: &wakes }.run());
        while !matches!(writer.state(), SyncState::Synced { .. }) {
            std::thread::yield_now();
        }
        // The change is written; then the settings cannot be read, as after damage on disk.
        let change = move |edit: &mut Edit<'_>| {
            edit.exclude_dir(std::path::Path::new("/excluded"))?;
            for name in ["settings.db", "settings.db-wal", "settings.db-shm"] {
                let path = dir.join(name);
                let len = std::fs::metadata(&path).unwrap().len();
                std::fs::write(&path, vec![0x5a; usize::try_from(len).unwrap()]).unwrap();
            }
            Ok(())
        };
        writer.write(change).unwrap().wait().unwrap();
        while !matches!(writer.state(), SyncState::Failed { .. }) {
            std::thread::yield_now();
        }
        writer.request_shutdown();
        running.join().unwrap();
    });
    assert!(shell.changes.lock().unwrap().contains(&Changes::EDITS), "the excluded directory shows");
}

#[test]
fn a_changed_source_directory_is_announced_once_the_sources_follow_it() {
    let data = tempfile::tempdir().unwrap();
    let host = crate::test_support::host(data.path());
    let (writer, wakes) = BackgroundWriter::new(data.path().into(), host, Vec::new().into());
    let shell = Arc::new(Recorded::default());
    let heard_edits = || shell.changes.lock().unwrap().contains(&Changes::EDITS);
    std::thread::scope(|scope| {
        let (writer, shell) = (&writer, &shell);
        let running = scope.spawn(move || Loop { writer, shell, wakes: &wakes }.run());
        while !matches!(writer.state(), SyncState::Synced { .. }) {
            std::thread::yield_now();
        }
        let change = |edit: &mut Edit<'_>| {
            Ok(edit.engine.store.set_source_directory("codex", Some("/elsewhere/codex"))?)
        };
        writer.write(change).unwrap().wait().unwrap();
        while !heard_edits() {
            std::thread::yield_now();
        }
        writer.request_shutdown();
        running.join().unwrap();
    });
    let changes = shell.changes.lock().unwrap();
    let edits = changes.iter().position(|changes| *changes == Changes::EDITS).unwrap();
    // A reload then reads where each agent's sessions are from the adapters the change configured.
    assert_eq!(shell.configured_before.lock().unwrap()[edits], 2, "{changes:?}");
}

/// Waits until the writer's state passes `done`, failing after ten seconds with what it was.
fn wait_for_state(writer: &BackgroundWriter, done: impl Fn(&SyncState) -> bool) {
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    loop {
        let state = writer.state();
        if done(&state) {
            return;
        }
        assert!(std::time::Instant::now() < deadline, "still {state:?}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn damage_readers_reported_while_a_recovery_was_offered_does_not_stop_the_recovered_writer() {
    let data = tempfile::tempdir().unwrap();
    let mut store = Writer::open(data.path()).unwrap();
    crate::test_support::add(&mut store, &[("s1", data.path())]);
    store.back_up_if_due(catch_store::BACKUP_INTERVAL, |_| Ok(u64::MAX)).unwrap();
    drop(store);
    let host = crate::test_support::host(data.path());
    let (writer, wakes) = BackgroundWriter::new(data.path().into(), host, Vec::new().into());
    let shell = Arc::new(Recorded::default());
    let archive = data.path().join("archive.db");
    // As opening a conversation whose block cannot be decoded reports it.
    let read_damage = || {
        let path = archive.clone();
        let _ = writer.read(move |_| Err::<(), _>(EngineError::Store(StoreError::Damaged { path })));
    };
    std::thread::scope(|scope| {
        let (writer, shell) = (&writer, &shell);
        let running = scope.spawn(move || {
            let running = Loop { writer, shell, wakes: &wakes };
            while let Some(damaged) = running.run()
                && running.offer_recovery(&damaged)
            {}
        });
        // A failed wait still lets the loop end, so the scope can join it.
        let _stop = StopOnDrop(writer);
        wait_for_state(writer, |state| matches!(state, SyncState::Synced { .. }));
        read_damage();
        wait_for_state(writer, |state| matches!(state, SyncState::Failed { recovery: Some(_), .. }));
        // The page keeps reading the damaged data while the offer waits for the user.
        read_damage();
        writer.request_backup_recovery().unwrap();
        wait_for_state(writer, |state| matches!(state, SyncState::Synced { .. }));
        drop(_stop);
        running.join().unwrap();
    });
}

struct StopOnDrop<'a>(&'a BackgroundWriter);

impl Drop for StopOnDrop<'_> {
    fn drop(&mut self) {
        self.0.request_shutdown();
    }
}

#[test]
fn an_isolated_first_file_reports_its_code() {
    let failure = ReadFailure {
        agent: AgentId("codex".into()),
        logical_path: "/bad.jsonl".into(),
        path: "/bad.jsonl".into(),
        permission_denied: false,
        problem: catch_domain::ReadProblem::Isolated { reason: catch_domain::QuarantineReason::InvalidData },
    };
    let report = SyncReport { failures: vec![failure], ..Default::default() };
    let SyncState::SyncedWithErrors { unread, .. } = completed(&report) else {
        panic!("a sync with an isolated file still finished");
    };
    assert_eq!(
        unread.problem,
        catch_domain::ReadProblem::Isolated { reason: catch_domain::QuarantineReason::InvalidData }
    );
    assert!(unread.quarantined && !unread.retried);
}
