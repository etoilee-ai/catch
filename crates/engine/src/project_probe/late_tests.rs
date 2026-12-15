//! Answers that arrive after the pass that asked for them gave up.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Instant;

use catch_domain::{GroupingReason, ProjectAssignment};

use super::tests::{ON_TIME, STALL, Stall, held, text, unreadable};
use crate::project;
use crate::test_support::{dir, engine};

#[test]
fn checking_for_stalled_reads_keeps_the_wake_owed_for_a_late_answer() {
    let home = tempfile::tempdir().unwrap();
    let late = dir(home.path(), "late");
    let mut probes = super::Probes::default();
    let (send, woke) = std::sync::mpsc::channel();
    probes.wake = Some(Arc::new(move || {
        let _ = send.send(());
    }));
    let stall = Stall::new(&late, STALL);
    probes.probe = stall.probe();
    let wanted = [text(&late)];
    let cx = super::Context {
        host: crate::test_support::host(home.path()),
        markers: Vec::new(),
        folders: Default::default(),
        git_dirs: false,
    };
    probes.begin();
    assert_eq!(probes.round(&wanted, cx)[&wanted[0]].issue, unreadable(&late));
    stall.open();
    let answered = Instant::now();
    while probes.running[&wanted[0]].late.load(Ordering::SeqCst) != super::ANSWERED {
        assert!(answered.elapsed() < ON_TIME, "the worker answers");
        std::thread::yield_now();
    }
    // Checking for stalled reads takes the answer in, but no pass of this sync uses it.
    assert!(!probes.stalled());
    probes.finish();
    woke.recv_timeout(ON_TIME).expect("the answer the sync missed still wakes the writer");
}

#[test]
fn a_late_git_directory_answer_is_not_taken_for_a_working_directory_read() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    // A bare repository inside another checkout, and a conversation that ran in it.
    let checkout = dir(home.path(), "work");
    let bare = checkout.join("cache.git");
    std::fs::create_dir_all(&bare).unwrap();
    std::fs::write(bare.join("config"), "[remote \"origin\"]\n\turl = git@github.com:org/cache.git\n")
        .unwrap();
    let mut engine = engine(data.path(), home.path());
    let keyed = Stall::new(Path::new(&format!("{}{}", super::GIT_DIR, text(&bare))), STALL);
    let plain = Stall::new(&bare, STALL);
    engine.project_probes.probe = held(&[&keyed, &plain]);
    engine.project_probes.begin();
    let wanted = [text(&bare)];
    let first = engine.read_directories(&wanted, true).unwrap();
    assert_eq!(first[&wanted[0]].issue.as_ref().map(|issue| issue.reason), Some(GroupingReason::ReadFailed));
    keyed.open();
    plain.open();
    engine.project_probes.wait_for_answer();
    engine.project_probes.backoff_elapsed();
    // The next sync reads the same path as a working directory.
    engine.project_probes.finish();
    engine.project_probes.begin();
    let seen = &engine.read_directories(&wanted, false).unwrap()[&wanted[0]];
    let found = project::resolve(seen, &engine.host, &[]);
    assert_eq!(
        found,
        ProjectAssignment::Project { root: text(&checkout) },
        "the enclosing checkout, not the bare repository"
    );
    engine.project_probes.finish();
}
