//! Crashes are real process exits: a child test process syncs the same data directory and exits
//! where the test asks, without unwinding, as a stack overflow or an aborted allocation would.

use std::collections::BTreeMap;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};

use catch_domain::{
    AgentId, Changes, Cursor, Event, FileRole, Fingerprint, HostEnv, ParsedRecord, ReadProblem, SyncState,
    WriteAction,
};
use catch_source::{
    DiscoveredFile, Discovery, ReadBatch, RecordStream, SourceAdapter, SourceParser, SourceReader,
};
use catch_store::{DocumentVersion, QuarantineReason, StoreError, Writer};

use super::exit_if_asked;
use crate::Engine;
use crate::SyncReport;
use crate::writer::{BackgroundWriter, Shell};

mod processes;

const DIR: &str = "CATCH_TEST_CRASH_DIR";

/// Session files `bad` and `healthy` in a directory, one record per line. A file's time is
/// `generation` seconds after 1970, which a test moves to change the file's version. In a child
/// process, reading `bad` with a `READ_CRASH` line exits, and so does parsing a `PARSE_CRASH` record.
#[derive(Clone)]
struct Files {
    root: PathBuf,
    generation: Arc<AtomicU64>,
    opened: Arc<Mutex<Vec<PathBuf>>>,
    parsed_crash: Arc<AtomicUsize>,
}

impl Files {
    fn at(root: &Path) -> Self {
        Self {
            root: root.to_owned(),
            generation: Arc::new(AtomicU64::new(1)),
            opened: Arc::default(),
            parsed_crash: Arc::default(),
        }
    }

    fn new(root: &Path) -> Self {
        std::fs::create_dir_all(root.join("project/.git")).unwrap();
        Self::at(root)
    }

    fn project(&self) -> PathBuf {
        self.root.join("project")
    }

    fn record(&self, session: &str, written: &[&Path]) -> String {
        let mut events = vec![Event::Prompt { text: format!("prompt of {session}") }];
        events.extend(written.iter().map(|path| Event::FileWritten {
            path: path.to_string_lossy().into(),
            action: WriteAction::Created,
        }));
        serde_json::to_string(&ParsedRecord {
            session_id: Some(session.into()),
            cwd: Some(self.project().to_string_lossy().into()),
            at: Some(1_000),
            events,
            ..Default::default()
        })
        .unwrap()
    }

    fn write(&self, name: &str, data: &str) {
        std::fs::write(self.root.join(name), data).unwrap();
    }

    /// What the breadcrumbs of `lane` hold, those of every process.
    fn crumbs(&self, lane: &str) -> Vec<String> {
        let suffix = format!(".{lane}.json");
        std::fs::read_dir(self.root.join("data/breadcrumbs"))
            .into_iter()
            .flatten()
            .flatten()
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(&suffix))
            .map(|entry| std::fs::read_to_string(entry.path()).unwrap())
            .collect()
    }

    fn opened_bad(&self) -> bool {
        self.opened.lock().unwrap().contains(&self.root.join("bad"))
    }

    fn millis(&self) -> i64 {
        i64::try_from(self.generation.load(Ordering::Relaxed) * 1_000).unwrap()
    }

    fn adapter(&self) -> SourceAdapter {
        SourceAdapter {
            id: AgentId("test".into()),
            name: "Test".into(),
            reader: Box::new(self.clone()),
            parser: Box::new(self.clone()),
            resume: None,
            setup: crate::test_support::SETUP,
        }
    }

    fn host(&self) -> HostEnv {
        HostEnv { home: self.root.clone(), vars: Default::default() }
    }

    fn engine(&self) -> Engine {
        Engine::new(Writer::open(&self.root.join("data")).unwrap(), vec![self.adapter()], self.host())
    }
}

/// The app around the writer, reading `Files`.
struct App(Files);

impl Shell for App {
    fn configure(&self, _: &BTreeMap<String, String>) -> Arc<[SourceAdapter]> {
        vec![self.0.adapter()].into()
    }

    fn changed(&self, _: Changes) {}

    fn synced(&self, _: &SyncReport) {}
}

impl SourceReader for Files {
    fn discover(&self) -> Discovery {
        let modified = UNIX_EPOCH + Duration::from_secs(self.generation.load(Ordering::Relaxed));
        let files = ["bad", "healthy"]
            .into_iter()
            .map(|name| self.root.join(name))
            .filter(|path| path.exists())
            .map(|path| DiscoveredFile {
                size: std::fs::metadata(&path).ok().map(|meta| meta.len()),
                path,
                role: FileRole::Main,
                archived: false,
                modified: Some(modified),
            })
            .collect();
        Discovery { files, failures: Vec::new() }
    }

    fn open(
        &self,
        file: &DiscoveredFile,
        cursor: Option<&Cursor>,
    ) -> io::Result<Option<Box<dyn RecordStream + '_>>> {
        let data = std::fs::read_to_string(&file.path)?;
        let size = data.len() as u64;
        if cursor.is_some_and(|cursor| cursor.size == size && cursor.modified == self.millis()) {
            return Ok(None);
        }
        self.opened.lock().unwrap().push(file.path.clone());
        if data.lines().any(|line| line == "READ_CRASH") {
            exit_if_asked("source");
        }
        let fingerprint = Fingerprint { head: 0, head_len: 0, tail: 0, tail_len: 0 };
        let records: Vec<String> = data.lines().map(str::to_owned).collect();
        let after = Cursor { offset: size, size, modified: self.millis(), compressed: false, fingerprint };
        // A file read again is read whole: its records replace the version archived before.
        Ok(Some(ReadBatch { records, cursor: after, rewritten: cursor.is_some() }.into_stream()))
    }

    fn strip_version(&self) -> u32 {
        1
    }

    fn watch_roots(&self) -> Vec<PathBuf> {
        Vec::new()
    }
}

impl SourceParser for Files {
    fn parse_version(&self) -> u32 {
        1
    }

    fn parse(&self, record: &str) -> ParsedRecord {
        let crash = match record {
            "READ_CRASH" => false,
            "PARSE_CRASH" => true,
            _ => return serde_json::from_str(record).unwrap(),
        };
        if crash {
            exit_if_asked("archive");
            self.parsed_crash.fetch_add(1, Ordering::Relaxed);
        }
        serde_json::from_str(&self.record("bad", &[])).unwrap()
    }
}

/// Syncs and extracts documents in a child process that ends as `during` asks (see
/// `exit_if_asked`), leaving what that process left in the data directory; returns its exit code.
fn child(root: &Path, during: &str) -> Option<i32> {
    child_with(root, during, &[])
}

fn child_with(root: &Path, during: &str, vars: &[(&str, &str)]) -> Option<i32> {
    let status = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "breadcrumb::tests::crashing_child"])
        .env(DIR, root)
        .env("CATCH_TEST_EXIT_DURING", during)
        .envs(vars.iter().copied())
        .status()
        .unwrap();
    status.code()
}

/// Exits a child process during `during`, as a crash there would.
fn crash(root: &Path, during: &str) {
    assert_eq!(child(root, during), Some(77), "the child exits during {during}");
}

#[test]
fn crashing_child() {
    let Some(root) = std::env::var_os(DIR) else { return };
    let files = Files::at(Path::new(&root));
    if std::env::var("CATCH_TEST_EXIT_DURING").as_deref() == Ok("start-quit") {
        // A launch that quits before it reads anything.
        files.engine().breadcrumbs.quit();
        std::process::exit(78);
    }
    if std::env::var("CATCH_TEST_EXIT_DURING").is_ok_and(|asked| asked.ends_with("-quit")) {
        quit_while_stalled(files);
    }
    let mut engine = files.engine();
    engine.sync().unwrap();
    finish(&mut engine);
}

/// Runs the app's writer until the work stalls, then quits as the app does: once the writer
/// confirms that it stopped, the process ends while the stalled work still runs. With
/// `CATCH_TEST_QUIT_AFTER=failure` the writer first drops its engine over damage and offers a
/// recovery, and the user quits from that offer.
fn quit_while_stalled(files: Files) -> ! {
    let after_failure = std::env::var("CATCH_TEST_QUIT_AFTER").as_deref() == Ok("failure");
    let data = files.root.join("data");
    if after_failure {
        // A backup, so the writer offers to go back to it instead of stopping.
        Writer::open(&data).unwrap().back_up_if_due(catch_store::BACKUP_INTERVAL, |_| Ok(u64::MAX)).unwrap();
    }
    let (writer, wakes) = BackgroundWriter::new(data.clone(), files.host(), Vec::new().into());
    let writer = Arc::new(writer);
    writer.start(wakes, App(files));
    wait_for(&writer, || super::STALLED.load(Ordering::SeqCst));
    if after_failure {
        // As a page reading damaged data reports it.
        let path = data.join("archive.db");
        let _ = writer.read(move |_| Err::<(), _>(crate::EngineError::Store(StoreError::Damaged { path })));
        wait_for(&writer, || matches!(writer.state(), SyncState::Failed { recovery: Some(_), .. }));
    }
    writer.request_shutdown().wait(Instant::now() + Duration::from_secs(10)).unwrap();
    std::process::exit(78);
}

fn wait_for(writer: &BackgroundWriter, done: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !done() {
        assert!(Instant::now() < deadline, "still {:?}", writer.state());
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn finish(engine: &mut Engine) {
    let deadline = Instant::now() + Duration::from_secs(15);
    while engine.index_documents(Arc::new(|| {})).unwrap() {
        assert!(Instant::now() < deadline, "document extraction did not finish");
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[derive(Clone, Copy, Debug)]
enum Release {
    Retry,
    Change,
}

#[test]
fn one_unclean_exit_is_a_strike_that_does_not_isolate() {
    let dir = tempfile::tempdir().unwrap();
    let files = Files::new(dir.path());
    files.write("bad", "READ_CRASH");
    crash(dir.path(), "source");
    assert!(!files.crumbs("sync").is_empty(), "an exit during a read leaves its breadcrumb");
    let mut engine = files.engine();
    assert!(engine.sync().unwrap().failures.is_empty(), "another cause may have ended the process");
    assert!(files.opened_bad());
    assert!(engine.reader().session("test", "bad").unwrap().is_some());
    drop(engine);
    assert!(files.crumbs("sync").is_empty(), "the read that got through took the strike with it");
}

#[test]
fn a_file_version_that_ends_the_process_twice_is_isolated_until_retried_or_changed() {
    // A source file that changes without being rewritten keeps its read isolated, as the next test
    // shows; an archived version that changes is parsed again.
    let cases = [("source", Release::Retry), ("archive", Release::Retry), ("archive", Release::Change)];
    for (during, release) in cases {
        let dir = tempfile::tempdir().unwrap();
        let files = Files::new(dir.path());
        let bad = if during == "source" {
            "READ_CRASH".to_owned()
        } else {
            format!("{}\nPARSE_CRASH", files.record("bad", &[]))
        };
        files.write("bad", &bad);
        files.write("healthy", &files.record("healthy", &[]));
        crash(dir.path(), during);
        crash(dir.path(), during);
        let mut engine = files.engine();
        for _ in 0..2 {
            let report = engine.sync().unwrap();
            assert_eq!(report.failures.len(), 1, "{during} {release:?}");
            assert_eq!(
                report.failures[0].problem,
                ReadProblem::Isolated { reason: QuarantineReason::Crashed }
            );
            assert_eq!(report.failures[0].path, dir.path().join("bad"));
            assert!(engine.reader().session("test", "healthy").unwrap().is_some());
            assert!(engine.reader().session("test", "bad").unwrap().is_none());
        }
        assert!(!files.opened_bad(), "an isolated read is not tried again");
        assert_eq!(files.parsed_crash.load(Ordering::Relaxed), 0, "an isolated parse is not tried again");
        match release {
            Release::Retry => engine.retry_quarantined_files().unwrap(),
            Release::Change => {
                files.generation.fetch_add(1, Ordering::Relaxed);
            }
        }
        assert!(engine.sync().unwrap().failures.is_empty(), "{during} {release:?}");
        assert!(engine.reader().session("test", "bad").unwrap().is_some());
        drop(engine);
    }
}

/// An agent appends to the conversation the user has open between launches. The read that ended the
/// process resumes from the same cursor every time, so what the agent appends cannot get it through.
#[test]
fn a_read_that_ends_the_process_is_isolated_while_the_agent_appends_until_the_file_is_rewritten() {
    let dir = tempfile::tempdir().unwrap();
    let files = Files::new(dir.path());
    let record = files.record("bad", &[]);
    files.write("bad", &format!("{record}\n"));
    assert!(files.engine().sync().unwrap().failures.is_empty());
    let append = |line: &str| {
        let mut file = std::fs::OpenOptions::new().append(true).open(dir.path().join("bad")).unwrap();
        writeln!(file, "{line}").unwrap();
        files.generation.fetch_add(1, Ordering::Relaxed);
    };
    append("READ_CRASH");
    crash(dir.path(), "source");
    append(&record);
    crash(dir.path(), "source");
    append(&record);
    assert_eq!(child(dir.path(), "source"), Some(0), "the third launch leaves the read aside");
    files.opened.lock().unwrap().clear();
    append(&record);
    let mut engine = files.engine();
    let report = engine.sync().unwrap();
    assert_eq!(
        report.failures.iter().map(|failure| &failure.problem).collect::<Vec<_>>(),
        [&ReadProblem::Isolated { reason: QuarantineReason::Crashed }],
        "appending leaves it isolated"
    );
    assert!(!files.opened_bad());
    // Shorter than what the archive read, so not what the read went over.
    files.write("bad", &format!("{}\n", files.record("b", &[])));
    assert!(engine.sync().unwrap().failures.is_empty());
    assert!(files.opened_bad());
    assert!(engine.reader().session("test", "b").unwrap().is_some());
    drop(engine);
}

#[test]
fn a_document_whose_extraction_ends_the_process_twice_waits_for_a_retry_or_a_change() {
    for release in [Release::Retry, Release::Change] {
        let dir = tempfile::tempdir().unwrap();
        let files = Files::new(dir.path());
        let notes = files.project().join("notes.txt");
        std::fs::write(&notes, "sapphire notes").unwrap();
        files.write("healthy", &files.record("healthy", &[&notes]));
        crash(dir.path(), "document");
        assert!(!files.crumbs("documents").is_empty(), "an exit during extraction leaves its breadcrumb");
        crash(dir.path(), "document");
        let mut engine = files.engine();
        for _ in 0..2 {
            assert!(engine.sync().unwrap().failures.is_empty());
            finish(&mut engine);
            assert!(engine.reader().document_body_matches("sapphire").unwrap().is_empty());
            assert!(engine.reader().document_versions().unwrap().is_empty());
        }
        let path = notes.to_string_lossy().into_owned();
        assert!(engine.reader().quarantined_documents().unwrap().contains_key(&path));
        match release {
            Release::Retry => engine.retry_quarantined_files().unwrap(),
            Release::Change => std::fs::write(&notes, "sapphire notes, revised").unwrap(),
        }
        engine.sync().unwrap();
        finish(&mut engine);
        assert_eq!(engine.reader().document_body_matches("sapphire").unwrap(), [path], "{release:?}");
        assert!(engine.reader().quarantined_documents().unwrap().is_empty());
        drop(engine);
    }
}

#[test]
fn a_conversion_that_outlives_its_engine_for_a_recovery_keeps_its_breadcrumb() {
    let dir = tempfile::tempdir().unwrap();
    let files = Files::new(dir.path());
    let engine = files.engine();
    let lane = Arc::clone(&engine.breadcrumbs.documents.conversion);
    let version = DocumentVersion { size: 1, modified_secs: 1, modified_nanos: 0, index_version: 1 };
    let working = lane.begin(super::Work::document("/held.pdf", version));
    // The writer drops its engine before a recovery opens another; the conversion runs on and can
    // still end the process.
    drop(engine);
    let crumbs = files.crumbs("conversions");
    assert!(crumbs.iter().any(|crumb| crumb.contains("/held.pdf")), "{crumbs:?}");
    drop(working);
    assert!(files.crumbs("conversions").is_empty(), "the conversion that ends removes it");
}

#[test]
fn work_that_ends_leaves_no_breadcrumb_and_a_sync_with_nothing_new_writes_none() {
    let dir = tempfile::tempdir().unwrap();
    let files = Files::new(dir.path());
    let notes = files.project().join("notes.txt");
    std::fs::write(&notes, "sapphire notes").unwrap();
    files.write("healthy", &files.record("healthy", &[&notes]));
    let mut engine = files.engine();
    assert!(engine.sync().unwrap().failures.is_empty());
    finish(&mut engine);
    assert_eq!(engine.reader().document_body_matches("sapphire").unwrap().len(), 1);
    let breadcrumbs = &engine.breadcrumbs;
    let lanes = [&breadcrumbs.sync, &breadcrumbs.documents.text, &breadcrumbs.documents.conversion];
    let lanes: Vec<_> = lanes.into_iter().map(|lane| lane.file()).collect();
    for lane in &lanes {
        assert!(!lane.exists(), "{lane:?}");
        // Work would replace this file or remove it.
        std::fs::write(lane, "left as it was").unwrap();
    }
    engine.sync().unwrap();
    finish(&mut engine);
    for lane in &lanes {
        assert_eq!(std::fs::read_to_string(lane).unwrap(), "left as it was", "{lane:?}");
    }
}
