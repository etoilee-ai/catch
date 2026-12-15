//! A working directory that answers after grouping gave up on it is grouped right away, not at the
//! next periodic sync.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use catch_domain::{Changes, GroupingReason};
use catch_source::SourceAdapter;
use catch_store::{Reader, Writer};

use super::run::INTERVAL;
use super::{BackgroundWriter, Shell};
use crate::SyncReport;

/// An app that hears nothing it needs to answer.
struct Quiet;

impl Shell for Quiet {
    fn configure(&self, _: &BTreeMap<String, String>) -> Arc<[SourceAdapter]> {
        Vec::new().into()
    }

    fn changed(&self, _: Changes) {}

    fn synced(&self, _: &SyncReport) {}
}

/// Whether `check` holds within `within`, as another process reading the store sees it.
fn eventually(within: Duration, check: impl Fn() -> bool) -> bool {
    let until = Instant::now() + within;
    while Instant::now() < until {
        if check() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    check()
}

#[test]
fn a_directory_that_answers_late_is_grouped_before_the_next_periodic_sync() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let repository = home.path().join("repository");
    let git = repository.join(".git/worktrees/app");
    std::fs::create_dir_all(&git).unwrap();
    std::fs::write(git.join("commondir"), "../..\n").unwrap();
    let work = home.path().join("work");
    std::fs::create_dir_all(&work).unwrap();
    // Opening a FIFO to read waits until something opens it to write: a `.git` file that stalls
    // the way one on a disconnected share does.
    let made = std::process::Command::new("mkfifo").arg(work.join(".git")).status().unwrap();
    assert!(made.success());
    let mut store = Writer::open(data.path()).unwrap();
    crate::test_support::add(&mut store, &[("s1", &work)]);
    drop(store);
    let host = crate::test_support::host(home.path());
    let (writer, wakes) = BackgroundWriter::new(data.path().into(), host, Arc::new([]));
    let writer = Arc::new(writer);
    writer.start(wakes, Quiet);

    let cwd = work.to_string_lossy().into_owned();
    let reader = || Reader::open(data.path()).ok();
    let gave_up = || {
        let issue = reader().and_then(|reader| reader.observation(&cwd).ok().flatten()?.issue);
        issue.is_some_and(|issue| issue.reason == GroupingReason::ReadFailed)
    };
    assert!(eventually(INTERVAL / 3, gave_up), "the first sync gives up on the stalled directory");
    std::fs::write(work.join(".git"), format!("gitdir: {}\n", git.display())).unwrap();
    let grouped = || {
        let session = reader().and_then(|reader| reader.session("claude-code", "s1").ok().flatten());
        session.is_some_and(|session| session.project_id == repository.to_string_lossy())
    };
    assert!(eventually(INTERVAL / 3, grouped), "the late answer is grouped without the periodic sync");
    writer.request_shutdown().wait(Instant::now() + INTERVAL).unwrap();
}
