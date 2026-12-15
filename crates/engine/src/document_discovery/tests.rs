use super::*;
use std::fs;
use std::time::UNIX_EPOCH;

#[test]
fn an_outstanding_filesystem_read_does_not_block_sync_or_bypass_a_later_exclusion() {
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let work = crate::test_support::dir(home.path(), "work");
    let mut engine = crate::test_support::engine(data.path(), home.path());
    crate::test_support::add(&mut engine.store, &[("s", &work)]);
    let session = engine.reader().document_sessions().unwrap().remove(0);
    let (send, receive) = mpsc::sync_channel(1);
    engine.document_discovery.pending.insert(work.to_string_lossy().into_owned(), receive);
    // The producer has sent nothing and remains alive: sync must return without waiting
    // for its IO to finish, and a second sync must not start another worker.
    engine.sync().unwrap();
    assert!(!engine.document_discovery.pending.is_empty());
    engine.edit(|edit| edit.exclude_dir(&work)).unwrap();
    assert!(send.send(Batch { walk: None, found: vec![(session, work.join("report.pdf"), 1)] }).is_ok());
    engine.sync().unwrap();
    assert!(engine.reader().written_files(None).unwrap().is_empty());
    assert!(engine.document_discovery.pending.is_empty());
}
#[test]
fn a_blocked_root_does_not_stop_another_root() {
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let blocked = crate::test_support::dir(home.path(), "a");
    let work = crate::test_support::dir(home.path(), "b");
    let path = work.join("report.pdf");
    fs::write(&path, b"document").unwrap();
    fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_times(fs::FileTimes::new().set_modified(UNIX_EPOCH + Duration::from_millis(1)))
        .unwrap();
    let mut engine = crate::test_support::engine(data.path(), home.path());
    crate::test_support::add(&mut engine.store, &[("blocked", &blocked), ("good", &work)]);
    let (_send, receive) = mpsc::sync_channel(1);
    engine.document_discovery.pending.insert(blocked.to_string_lossy().into_owned(), receive);
    engine.sync().unwrap();
    assert_eq!(engine.reader().written_files(None).unwrap().len(), 1);
    for _ in 0..3 {
        engine.sync().unwrap();
        assert!(engine.document_discovery.pending.len() <= MAX_WORKERS);
    }
}

#[cfg(target_os = "linux")]
#[test]
fn a_paused_walk_keeps_no_directory_handles() {
    let dir = tempfile::tempdir().unwrap();
    for i in 0..300 {
        fs::write(dir.path().join(format!("report-{i}.pdf")), b"document").unwrap();
    }
    let cwd = dir.path().to_string_lossy().into_owned();
    let session = DocumentSession {
        agent: "codex".into(),
        session_id: "s".into(),
        cwd: cwd.clone(),
        first: 0,
        last: i64::MAX - 2000,
    };
    let batch = scan(Walk::new(dir.path().to_owned()), std::slice::from_ref(&session), &|_| true, &[]);
    assert!(!batch.found.is_empty());
    assert!(batch.walk.is_some());
    let held = fs::read_dir("/proc/self/fd")
        .unwrap()
        .filter_map(Result::ok)
        .filter_map(|fd| fs::read_link(fd.path()).ok())
        .any(|path| path.starts_with(dir.path()));
    assert!(!held, "paused scans must not retain references to a mounted volume");
    let mut total = batch.found.len();
    let mut state = batch.walk;
    while let Some(walk) = state {
        let next = scan(walk, std::slice::from_ref(&session), &|_| true, &[]);
        total += next.found.len();
        state = next.walk;
    }
    assert_eq!(total, 300, "resuming snapshots must neither skip nor repeat documents");
}

#[test]
fn slow_root_admission_still_advances_each_batch() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("report.pdf"), b"document").unwrap();
    let session = DocumentSession {
        agent: "codex".into(),
        session_id: "s".into(),
        cwd: dir.path().to_string_lossy().into_owned(),
        first: 0,
        last: i64::MAX - 2000,
    };
    let mut state = Some(Walk::new(dir.path().to_owned()));
    let mut found = Vec::new();
    for _ in 0..2 {
        let first = std::cell::Cell::new(true);
        let batch = scan(
            state.take().unwrap(),
            std::slice::from_ref(&session),
            &|_| {
                if first.replace(false) {
                    std::thread::sleep(SLICE + Duration::from_millis(10));
                }
                true
            },
            &[],
        );
        state = batch.walk;
        found.extend(batch.found);
    }
    assert!(state.is_none(), "successful slow admission must not keep the same queue forever");
    assert_eq!(found.len(), 1);
}
