//! Breadcrumbs belong to the process that writes them: an ended process's are taken over, a live
//! one's are left alone, and quitting is no crash.

use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use catch_domain::{ReadProblem, SyncState};
use catch_store::{DocumentVersion, QuarantineReason};

use super::{App, Files, child, child_with, crash, finish, wait_for};
use crate::writer::BackgroundWriter;

#[test]
fn quitting_while_a_document_is_extracted_is_no_crash() {
    let dir = tempfile::tempdir().unwrap();
    let files = Files::new(dir.path());
    let notes = files.project().join("notes.txt");
    std::fs::write(&notes, "sapphire notes").unwrap();
    files.write("healthy", &files.record("healthy", &[&notes]));
    for _ in 0..2 {
        assert_eq!(child(dir.path(), "document-quit"), Some(78), "the child quits during extraction");
    }
    let mut engine = files.engine();
    engine.sync().unwrap();
    finish(&mut engine);
    let path = notes.to_string_lossy().into_owned();
    assert_eq!(engine.reader().document_body_matches("sapphire").unwrap(), [path], "two quits are no crash");
    assert!(engine.reader().quarantined_documents().unwrap().is_empty());
}

#[test]
fn quitting_after_the_writer_dropped_its_engine_over_damage_is_no_crash() {
    let dir = tempfile::tempdir().unwrap();
    let files = Files::new(dir.path());
    let notes = files.project().join("notes.txt");
    std::fs::write(&notes, "sapphire notes").unwrap();
    files.write("healthy", &files.record("healthy", &[&notes]));
    for _ in 0..2 {
        let quit = child_with(dir.path(), "document-quit", &[("CATCH_TEST_QUIT_AFTER", "failure")]);
        assert_eq!(quit, Some(78), "the child quits from the recovery offer");
    }
    let mut engine = files.engine();
    engine.sync().unwrap();
    finish(&mut engine);
    let path = notes.to_string_lossy().into_owned();
    assert_eq!(engine.reader().document_body_matches("sapphire").unwrap(), [path], "two quits are no crash");
}

#[test]
fn a_strike_carried_through_an_ordinary_quit_still_counts_at_the_next_crash() {
    let dir = tempfile::tempdir().unwrap();
    let files = Files::new(dir.path());
    files.write("bad", "READ_CRASH");
    crash(dir.path(), "source");
    assert_eq!(child(dir.path(), "start-quit"), Some(78), "a launch quits before it reads the file");
    crash(dir.path(), "source");
    let mut engine = files.engine();
    let report = engine.sync().unwrap();
    assert_eq!(report.failures.len(), 1, "the version ended two processes");
    assert_eq!(report.failures[0].problem, ReadProblem::Isolated { reason: QuarantineReason::Crashed });
}

#[test]
fn quitting_leaves_alone_the_breadcrumbs_of_another_live_process() {
    let dir = tempfile::tempdir().unwrap();
    let files = Files::new(dir.path());
    let data = dir.path().join("data");
    // Another process with an engine on the same data, such as `catch sync`, extracting a document.
    let other = crate::breadcrumb::Breadcrumbs::open(&data);
    let version = DocumentVersion { size: 1, modified_secs: 1, modified_nanos: 0, index_version: 1 };
    let theirs = other.documents.text.begin(crate::breadcrumb::Work::document("/theirs.txt", version));
    let (writer, wakes) = BackgroundWriter::new(data.clone(), files.host(), Vec::new().into());
    let writer = Arc::new(writer);
    writer.start(wakes, App(files.clone()));
    wait_for(&writer, || matches!(writer.state(), SyncState::Synced { .. }));
    writer.request_shutdown().wait(Instant::now() + Duration::from_secs(10)).unwrap();
    let crumb = std::fs::read_to_string(other.documents.text.file()).unwrap();
    assert!(crumb.contains("/theirs.txt"), "{crumb}");
    drop(theirs);
}

#[test]
fn opening_takes_over_an_ended_process_and_leaves_a_live_one_alone() {
    let dir = tempfile::tempdir().unwrap();
    let files = Files::new(dir.path());
    files.write("bad", "READ_CRASH");
    let data = dir.path().join("data");
    let other = crate::breadcrumb::Breadcrumbs::open(&data);
    let version = DocumentVersion { size: 1, modified_secs: 1, modified_nanos: 0, index_version: 1 };
    let theirs = other.documents.text.begin(crate::breadcrumb::Work::document("/theirs.txt", version));
    // The first child ends while it reads; the second takes that over, a strike, and ends the same.
    crash(dir.path(), "source");
    crash(dir.path(), "source");
    let mut engine = files.engine();
    let report = engine.sync().unwrap();
    assert_eq!(report.failures[0].problem, ReadProblem::Isolated { reason: QuarantineReason::Crashed });
    assert!(files.crumbs("sync").is_empty(), "the ended processes' breadcrumbs went with their strikes");
    let crumbs = files.crumbs("documents");
    assert_eq!(crumbs.len(), 1, "{crumbs:?}");
    assert!(crumbs[0].contains("/theirs.txt"), "the live process's breadcrumb stays: {crumbs:?}");
    drop(theirs);
    drop(engine);
}

#[test]
fn a_process_never_takes_the_identity_of_one_that_ended() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let crumbs = data.join("breadcrumbs");
    std::fs::create_dir_all(&crumbs).unwrap();
    // An ended process with the identity this one would take next, as a reused process id gives.
    let id = format!("{}-{}", std::process::id(), crate::breadcrumb::OPENED.load(Ordering::Relaxed));
    let version = DocumentVersion { size: 1, modified_secs: 1, modified_nanos: 0, index_version: 1 };
    let work = crate::breadcrumb::Work::document("/notes.txt", version);
    let left = crate::breadcrumb::Crumb { working: Some(work.clone()), struck: None };
    std::fs::write(crumbs.join(format!("{id}.lock")), "").unwrap();
    std::fs::write(crumbs.join(format!("{id}.documents.json")), serde_json::to_vec(&left).unwrap()).unwrap();
    let breadcrumbs = crate::breadcrumb::Breadcrumbs::open(&data);
    let lane = &breadcrumbs.documents.text;
    assert_ne!(lane.file(), crumbs.join(format!("{id}.documents.json")), "the identity is taken already");
    let taken = lane.state().struck.as_ref().is_some_and(|struck| struck.work == work && struck.count == 1);
    assert!(taken, "the ended process's work under way is a strike carried on");
    assert!(!crumbs.join(format!("{id}.lock")).exists(), "and its files went");
}

#[test]
fn work_that_gets_through_after_quitting_still_clears_its_strike() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let crumbs = data.join("breadcrumbs");
    std::fs::create_dir_all(&crumbs).unwrap();
    // A process that ended while it extracted this document: a strike this one carries on.
    let version = DocumentVersion { size: 1, modified_secs: 1, modified_nanos: 0, index_version: 1 };
    let work = crate::breadcrumb::Work::document("/notes.txt", version);
    let left = crate::breadcrumb::Crumb { working: Some(work.clone()), struck: None };
    std::fs::write(crumbs.join("0-0.lock"), "").unwrap();
    std::fs::write(crumbs.join("0-0.documents.json"), serde_json::to_vec(&left).unwrap()).unwrap();
    let breadcrumbs = crate::breadcrumb::Breadcrumbs::open(&data);
    let working = breadcrumbs.documents.text.begin(work);
    breadcrumbs.quit();
    // The extraction gets through while the app waits for its work to stop.
    drop(working);
    drop(breadcrumbs);
    let next = crate::breadcrumb::Breadcrumbs::open(&data);
    assert!(next.documents.text.state().struck.is_none(), "the strike went with the work that got through");
}
