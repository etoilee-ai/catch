use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use catch_domain::{
    DirLevel, GroupingIssue, GroupingReason, Observation, ObservationStatus, PENDING_PROJECT_ID,
    ProjectAssignment,
};

use super::{Probe, read};
use crate::test_support::{add, dir, engine, project_of};
use crate::{BATCH_RECORDS, Engine};

/// Longer than any deadline the engine keeps, so a sync that waits for a stalled read shows.
pub(super) const STALL: Duration = Duration::from_secs(10);
/// A sync that does not wait for the stalled read returns well within this.
pub(super) const ON_TIME: Duration = Duration::from_secs(5);

/// A file system that stalls: reading under `under` waits until the test opens the gate (or for
/// `wait`), then reads the disk as Catch does.
pub(super) struct Stall {
    under: PathBuf,
    wait: Duration,
    open: Mutex<bool>,
    opened: Condvar,
    calls: AtomicUsize,
}

impl Stall {
    pub(super) fn new(under: &Path, wait: Duration) -> Arc<Self> {
        Arc::new(Self {
            under: under.to_path_buf(),
            wait,
            open: Mutex::new(false),
            opened: Condvar::new(),
            calls: AtomicUsize::new(0),
        })
    }

    pub(super) fn probe(self: &Arc<Self>) -> Probe {
        held(&[self])
    }

    /// Waits at the gate when `cwd` is under this stall's directory.
    fn hold(&self, cwd: &Path) {
        if cwd.starts_with(&self.under) {
            self.calls.fetch_add(1, Ordering::SeqCst);
            let open = self.open.lock().unwrap();
            drop(self.opened.wait_timeout_while(open, self.wait, |open| !*open).unwrap());
        }
    }

    fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }

    pub(super) fn open(&self) {
        *self.open.lock().unwrap() = true;
        self.opened.notify_all();
    }
}

/// A probe that waits at each of `stalls` whose directory it reads.
pub(super) fn held(stalls: &[&Arc<Stall>]) -> Probe {
    let stalls: Vec<_> = stalls.iter().map(|stall| Arc::clone(stall)).collect();
    Arc::new(move |cwd, cx| {
        for stall in &stalls {
            stall.hold(cwd);
        }
        read(cwd, cx)
    })
}

pub(super) fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

pub(super) fn unreadable(cwd: &Path) -> Option<GroupingIssue> {
    Some(GroupingIssue { reason: GroupingReason::ReadFailed, path: text(cwd) })
}

fn timed_sync(engine: &mut Engine) -> (Duration, bool) {
    let started = Instant::now();
    let report = engine.sync().unwrap();
    (started.elapsed(), report.changed)
}

#[test]
fn a_stalled_directory_leaves_the_sync_on_time_and_shows_as_unreadable() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let share = dir(home.path(), "share");
    let mut engine = engine(data.path(), home.path());
    add(&mut engine.store, &[("s1", &share)]);
    let stall = Stall::new(&share, STALL);
    engine.project_probes.probe = stall.probe();

    let (took, _) = timed_sync(&mut engine);
    assert!(took < ON_TIME, "the sync waited {took:?} for a directory that does not answer");
    let seen = engine.reader().observation(&text(&share)).unwrap().unwrap();
    assert_eq!((seen.status, seen.issue), (ObservationStatus::Missing, unreadable(&share)));
    assert_eq!(project_of(&engine, "s1"), PENDING_PROJECT_ID);
    stall.open();
}

#[test]
fn a_stall_keeps_the_resolution_the_directory_had() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let share = dir(home.path(), "share");
    let mut engine = engine(data.path(), home.path());
    add(&mut engine.store, &[("s1", &share)]);
    // A legacy directory-only identity is checked again, and the check stalls.
    let legacy = Observation {
        cwd: text(&share),
        status: ObservationStatus::Resolved,
        levels: vec![DirLevel {
            dir: text(&share),
            git: None,
            markers: Vec::new(),
            remote: None,
            remote_unread: None,
        }],
        issue: None,
        needs_recheck: true,
    };
    engine.store.put_observation(&legacy, 1).unwrap();
    let root = ProjectAssignment::Project { root: text(&share) };
    engine.store.set_projects(&[("claude-code".into(), "s1".into(), root)]).unwrap();
    let stall = Stall::new(&share, STALL);
    engine.project_probes.probe = stall.probe();

    let (took, _) = timed_sync(&mut engine);
    assert!(took < ON_TIME, "the sync waited {took:?} for a directory that does not answer");
    assert_eq!(engine.reader().observation(&text(&share)).unwrap(), Some(legacy.clone()));
    assert_eq!(project_of(&engine, "s1"), text(&share), "a stall does not regroup the conversation");
    let (_, changed) = timed_sync(&mut engine);
    assert!(!changed, "a directory that still does not answer writes nothing");
    assert_eq!(engine.reader().observation(&text(&share)).unwrap(), Some(legacy));
    stall.open();
}

#[test]
fn a_stalled_directory_is_not_read_again_until_its_backoff_ends() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    // The share answers late that the directory is gone, so it stays unresolved.
    let gone = home.path().join("share").join("gone");
    let mut engine = engine(data.path(), home.path());
    add(&mut engine.store, &[("s1", &gone)]);
    let stall = Stall::new(&gone, STALL);
    engine.project_probes.probe = stall.probe();

    engine.sync().unwrap();
    assert_eq!(stall.calls(), 1);
    stall.open();
    engine.project_probes.wait_for_answer();
    engine.sync().unwrap();
    assert_eq!(stall.calls(), 1, "a stalled directory is not read again within its backoff");
    let seen = engine.reader().observation(&text(&gone)).unwrap().unwrap();
    assert_eq!(seen.issue.map(|issue| issue.reason), Some(GroupingReason::Missing), "late answer used");
    let (_, changed) = timed_sync(&mut engine);
    assert_eq!((stall.calls(), changed), (1, false), "nothing is read or written again in the backoff");

    engine.project_probes.backoff_elapsed();
    engine.sync().unwrap();
    assert_eq!(stall.calls(), 2, "after its backoff the directory is read again");
}

#[test]
fn a_late_answer_is_applied_when_it_arrives() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let share = dir(home.path(), "share");
    let mut engine = engine(data.path(), home.path());
    add(&mut engine.store, &[("s1", &share)]);
    let stall = Stall::new(&share, STALL);
    engine.project_probes.probe = stall.probe();
    engine.sync().unwrap();
    let seen = engine.reader().observation(&text(&share)).unwrap().unwrap();
    assert_eq!(seen.issue, unreadable(&share), "the first sync gave up on the directory");

    stall.open();
    engine.project_probes.wait_for_answer();
    engine.sync().unwrap();
    let seen = engine.reader().observation(&text(&share)).unwrap().unwrap();
    assert_eq!((seen.status, seen.issue), (ObservationStatus::Resolved, None));
    assert_eq!(project_of(&engine, "s1"), text(&share));
    assert_eq!(stall.calls(), 1, "the answer came from the read that stalled");
}

/// `count` conversations, each in a directory of its own under `share`, with their session ids.
fn stalled_directories(engine: &mut Engine, share: &Path, count: usize) -> (Vec<String>, Vec<PathBuf>) {
    let cwds: Vec<_> = (0..count).map(|n| dir(share, &format!("p{n}"))).collect();
    let ids: Vec<_> = (0..count).map(|n| format!("s{n}")).collect();
    let sessions: Vec<_> = ids.iter().map(String::as_str).zip(cwds.iter().map(PathBuf::as_path)).collect();
    add(&mut engine.store, &sessions);
    (ids, cwds)
}

fn never_read(engine: &Engine, cwds: &[PathBuf]) -> usize {
    cwds.iter().filter(|cwd| engine.reader().observation(&text(cwd)).unwrap().is_none()).count()
}

#[test]
fn reads_past_the_deadline_leave_room_for_other_directories() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let share = home.path().join("share");
    let mut engine = engine(data.path(), home.path());
    let (ids, cwds) = stalled_directories(&mut engine, &share, super::MAX_READS + 1);
    let stall = Stall::new(&share, STALL);
    engine.project_probes.probe = stall.probe();

    let (took, _) = timed_sync(&mut engine);
    assert!(took < ON_TIME, "the sync waited {took:?} for directories that do not answer");
    assert_eq!(stall.calls(), super::MAX_READS, "no more reads at once than the bound");
    assert_eq!(never_read(&engine, &cwds), 1, "a directory no worker read records no finding");
    assert!(ids.iter().all(|id| project_of(&engine, id) == PENDING_PROJECT_ID));
    engine.project_probes.backoff_elapsed();
    engine.sync().unwrap();
    assert_eq!(
        stall.calls(),
        super::MAX_READS + 1,
        "reads past the deadline leave their slots to the directory not read yet, and get no second worker"
    );

    // A new conversation in a local directory is grouped while those reads stay blocked.
    let local = dir(home.path(), "local");
    add(&mut engine.store, &[("local", &local)]);
    engine.sync().unwrap();
    assert_eq!(project_of(&engine, "local"), text(&local), "a dead share does not starve local directories");
    assert_eq!(stall.calls(), super::MAX_READS + 1);

    stall.open();
    for _ in 0..cwds.len() {
        engine.project_probes.wait_for_answer();
    }
    engine.sync().unwrap();
    for (id, cwd) in ids.iter().zip(&cwds) {
        assert_eq!(project_of(&engine, id), text(cwd), "every directory is grouped once it answers");
    }
}

#[test]
fn blocked_reads_hold_no_more_threads_than_their_cap() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let share = home.path().join("share");
    let mut engine = engine(data.path(), home.path());
    let (_, cwds) = stalled_directories(&mut engine, &share, super::MAX_THREADS + 1);
    let stall = Stall::new(&share, STALL);
    engine.project_probes.probe = stall.probe();

    // Each sync starts reads for directories not read yet once the earlier reads are blocked.
    for _ in 0..cwds.len() {
        let before = stall.calls();
        engine.sync().unwrap();
        if stall.calls() == before {
            break;
        }
    }
    assert_eq!(stall.calls(), super::MAX_THREADS, "blocked reads hold at most the thread cap");
    assert_eq!(never_read(&engine, &cwds), 1);
    stall.open();
}

/// Agent files, newest first, each a full batch of records of one conversation in its directory,
/// so a sync groups after each file as an import does.
struct Batches(Vec<(String, PathBuf)>);

impl catch_source::SourceReader for Batches {
    fn discover(&self) -> catch_source::Discovery {
        let files = (0u64..).zip(&self.0).map(|(age, (session, _))| catch_source::DiscoveredFile {
            size: None,
            path: PathBuf::from(format!("/{session}.jsonl")),
            role: catch_domain::FileRole::Main,
            modified: Some(std::time::UNIX_EPOCH + Duration::from_secs(1_000 - age)),
            archived: false,
        });
        catch_source::Discovery { files: files.collect(), failures: Vec::new() }
    }

    fn open(
        &self,
        file: &catch_source::DiscoveredFile,
        cursor: Option<&catch_domain::Cursor>,
    ) -> std::io::Result<Option<Box<dyn catch_source::RecordStream + '_>>> {
        let Some((session, cwd)) =
            self.0.iter().find(|(session, _)| file.path.ends_with(format!("{session}.jsonl")))
        else {
            return Ok(None);
        };
        if cursor.is_some() {
            return Ok(None);
        }
        let fingerprint = catch_domain::Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 };
        let cursor = catch_domain::Cursor { offset: 1, fingerprint, size: 1, modified: 0, compressed: false };
        let record = format!("{session}\t{}", cwd.display());
        let batch =
            catch_source::ReadBatch { records: vec![record; BATCH_RECORDS], cursor, rewritten: false };
        Ok(Some(batch.into_stream()))
    }

    fn strip_version(&self) -> u32 {
        1
    }

    fn watch_roots(&self) -> Vec<PathBuf> {
        Vec::new()
    }
}

impl catch_source::SourceParser for Batches {
    fn parse_version(&self) -> u32 {
        1
    }

    fn parse(&self, record: &str) -> catch_domain::ParsedRecord {
        let (session, cwd) = record.split_once('\t').unwrap();
        catch_domain::ParsedRecord {
            session_id: Some(session.into()),
            at: Some(1),
            cwd: Some(cwd.into()),
            events: vec![catch_domain::Event::Prompt { text: "a prompt".into() }],
            ..Default::default()
        }
    }
}

#[test]
fn a_sync_waits_for_stalled_directories_at_most_one_deadline_in_all() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let share = home.path().join("share");
    let files: Vec<_> = (0..4).map(|n| (format!("s{n}"), dir(&share, &format!("p{n}")))).collect();
    let adapter = |files: &[(String, PathBuf)]| catch_source::SourceAdapter {
        id: catch_domain::AgentId("claude-code".into()),
        name: "Claude Code".into(),
        reader: Box::new(Batches(files.to_vec())),
        parser: Box::new(Batches(Vec::new())),
        resume: None,
        setup: crate::test_support::SETUP,
    };
    let writer = catch_store::Writer::open(data.path()).unwrap();
    let mut engine = Engine::new(writer, vec![adapter(&files)], crate::test_support::host(home.path()));
    let stall = Stall::new(&share, STALL);
    engine.project_probes.probe = stall.probe();

    // Each file is a batch: the sync groups after each of the first three and once at the end,
    // and each of those passes meets a directory of its own that does not answer.
    let (took, _) = timed_sync(&mut engine);
    assert_eq!(stall.calls(), files.len(), "every pass started reading its directory");
    // The waits the passes count, which a loaded runner does not stretch as it does the sync...
    let waited = engine.project_probes.waited();
    assert!(waited < super::DEADLINE * 3 / 2, "the passes waited {waited:?}, more than one deadline in all");
    // ...and the sync's own time, which no count can hide: four passes waiting a deadline each.
    assert!(took < super::DEADLINE * 3, "the sync took {took:?}, as if its passes waited apart");
    assert!(files.iter().all(|(id, _)| project_of(&engine, id) == PENDING_PROJECT_ID));
    stall.open();
}

/// What the writer would hear when a read answers after its pass gave up on it.
fn wakes(engine: &mut Engine) -> std::sync::mpsc::Receiver<()> {
    let (send, receive) = std::sync::mpsc::channel();
    engine.wake_on_late_reads(move || {
        let _ = send.send(());
    });
    receive
}

#[test]
fn a_read_answered_after_its_pass_gave_up_wakes_the_writer() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let share = home.path().join("share");
    // Newest first: a local directory read within its pass, one that stalls and spends the sync's
    // waiting, and a local one the last pass starts with nothing left to wait.
    let files = [
        ("first".to_owned(), dir(home.path(), "first")),
        ("stalled".to_owned(), dir(&share, "stalled")),
        ("last".to_owned(), dir(home.path(), "last")),
    ];
    let adapter = catch_source::SourceAdapter {
        id: catch_domain::AgentId("claude-code".into()),
        name: "Claude Code".into(),
        reader: Box::new(Batches(files.to_vec())),
        parser: Box::new(Batches(Vec::new())),
        resume: None,
        setup: crate::test_support::SETUP,
    };
    let writer = catch_store::Writer::open(data.path()).unwrap();
    let mut engine = Engine::new(writer, vec![adapter], crate::test_support::host(home.path()));
    let stall = Stall::new(&share, STALL);
    // The last directory answers only once the test has seen what the sync left pending.
    let last = Stall::new(&files[2].1, STALL);
    engine.project_probes.probe = held(&[&stall, &last]);
    let woke = wakes(&mut engine);

    engine.sync().unwrap();
    assert_eq!(project_of(&engine, "first"), text(&files[0].1));
    assert_eq!(project_of(&engine, "last"), PENDING_PROJECT_ID, "the last pass could not wait for it");
    assert!(
        woke.recv_timeout(Duration::from_millis(200)).is_err(),
        "a read answered in its pass wakes nothing"
    );
    last.open();
    woke.recv_timeout(ON_TIME).expect("the answer the last pass gave up on wakes the writer");
    // The sync the writer starts on that wake groups it.
    engine.sync().unwrap();
    assert_eq!(project_of(&engine, "last"), text(&files[2].1));
    assert!(woke.recv_timeout(Duration::from_millis(200)).is_err(), "that answer woke the writer once");
    stall.open();
    woke.recv_timeout(ON_TIME).expect("the stalled read's answer wakes the writer too");
}

#[test]
fn a_late_answer_the_same_sync_used_wakes_nothing_and_one_it_missed_wakes_once() {
    let home = tempfile::tempdir().unwrap();
    let (used, missed) = (dir(home.path(), "used"), dir(home.path(), "missed"));
    let mut probes = super::Probes::default();
    let (send, woke) = std::sync::mpsc::channel();
    probes.wake = Some(Arc::new(move || {
        let _ = send.send(());
    }));
    let cx = || super::Context {
        host: crate::test_support::host(home.path()),
        markers: Vec::new(),
        folders: Default::default(),
        git_dirs: false,
    };

    // A pass gives up on a read whose answer comes before the sync's next pass, which uses it.
    let stall = Stall::new(&used, STALL);
    probes.probe = stall.probe();
    let wanted = [text(&used)];
    probes.begin();
    assert_eq!(probes.round(&wanted, cx())[&wanted[0]].issue, unreadable(&used));
    stall.open();
    probes.wait_for_answer();
    assert_eq!(probes.round(&wanted, cx())[&wanted[0]].issue, None, "the next pass uses the answer");
    probes.finish();
    assert!(woke.recv_timeout(Duration::from_millis(300)).is_err(), "nothing is left for another sync");

    // An answer that comes after the sync's last pass wakes the writer, once.
    let stall = Stall::new(&missed, STALL);
    probes.probe = stall.probe();
    let wanted = [text(&missed)];
    probes.begin();
    assert_eq!(probes.round(&wanted, cx())[&wanted[0]].issue, unreadable(&missed));
    stall.open();
    probes.finish();
    woke.recv_timeout(ON_TIME).expect("an answer the sync missed wakes the writer");
    assert!(woke.recv_timeout(Duration::from_millis(300)).is_err(), "it wakes the writer once");
}
