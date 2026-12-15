use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use catch_source::{DiscoveredFile, SourceReader};
use catch_store::FileKey;

use super::*;
use crate::test_support::{Files, Prompts};

#[test]
fn an_import_reads_the_newest_files_first_and_shows_each_batch() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let adapter = SourceAdapter {
        id: AgentId("claude-code".into()),
        name: "Claude Code".into(),
        reader: Box::new(Files(vec![("old", 100), ("new", 300), ("mid", 200)], None)),
        parser: Box::new(Prompts),
        resume: None,
        setup: crate::test_support::SETUP,
    };
    let host = crate::test_support::host(home.path());
    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), vec![adapter], host);
    let mut shown = Vec::new();
    engine
        .sync_with(|progress| {
            // What another process, such as the app's UI, can read at this point.
            let page = Reader::open(data.path()).unwrap().sessions(None, None, false, 10).unwrap();
            let ids: Vec<String> = page.sessions.into_iter().map(|s| s.session_id).collect();
            shown.push((progress, ids));
        })
        .unwrap();
    let progress = |done| SyncProgress::Reading { done, total: 3 };
    assert_eq!(
        shown,
        [(progress(1), vec!["new".to_owned()]), (progress(2), vec!["new".into(), "mid".into()])]
    );
    assert_eq!(engine.reader().sessions(None, None, false, 10).unwrap().total, 3);

    let mut reports = 0;
    engine.sync_with(|_| reports += 1).unwrap();
    assert_eq!(reports, 0, "a sync with little to read is one batch");
}

#[test]
fn a_conversation_in_an_excluded_directory_is_never_stored() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let secret = home.path().join("secret");
    let adapter = SourceAdapter {
        id: AgentId("claude-code".into()),
        name: "Claude Code".into(),
        resume: None,
        setup: crate::test_support::SETUP,
        reader: Box::new(Files(vec![("a", 100)], Some(secret.join("app").to_string_lossy().into_owned()))),
        parser: Box::new(Prompts),
    };
    let host = crate::test_support::host(home.path());
    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), vec![adapter], host);
    engine.edit(|edit| edit.exclude_dir(&secret)).unwrap();
    let report = engine.sync().unwrap();
    assert_eq!((report.files_read, report.records_added), (1, 0));

    let file = engine.reader().file(FileKey { agent: "claude-code", path: "/a.jsonl" }).unwrap().unwrap();
    assert!(file.excluded);
    assert!(engine.reader().records(file.id, file.version, 0).unwrap().is_empty());
    assert_eq!(engine.reader().sessions(Some(""), None, false, 10).unwrap().total, 0);
    // Its cursor moved on: the next sync does not read the file again.
    assert_eq!(engine.sync().unwrap().files_read, 0);
}

#[test]
fn a_directory_is_observed_once_per_sync_however_many_batches() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let later = home.path().join("later");
    let adapter = SourceAdapter {
        id: AgentId("claude-code".into()),
        name: "Claude Code".into(),
        reader: Box::new(Files(
            vec![("a", 300), ("b", 200), ("c", 100)],
            Some(later.to_string_lossy().into_owned()),
        )),
        parser: Box::new(Prompts),
        resume: None,
        setup: crate::test_support::SETUP,
    };
    let host = crate::test_support::host(home.path());
    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), vec![adapter], host);
    // The directory appears after the first batch observed it missing; observing it again in
    // a later batch would find it.
    engine.sync_with(|_| std::fs::create_dir_all(later.join(".git")).unwrap()).unwrap();
    let cwd = later.to_string_lossy();
    let status = |engine: &Engine| engine.reader().observation(&cwd).unwrap().map(|o| o.status);
    assert_eq!(status(&engine), Some(ObservationStatus::Missing));

    engine.sync().unwrap();
    assert_eq!(status(&engine), Some(ObservationStatus::Resolved), "the next sync looks again");
    let projects = engine.reader().projects().unwrap();
    assert_eq!((projects.len(), projects[0].session_count), (1, 3));
}

#[test]
fn a_sync_says_whether_it_wrote_anything() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let later = home.path().join("later");
    let adapter = SourceAdapter {
        id: AgentId("claude-code".into()),
        name: "Claude Code".into(),
        reader: Box::new(Files(vec![("a", 100)], Some(later.to_string_lossy().into_owned()))),
        parser: Box::new(Prompts),
        resume: None,
        setup: crate::test_support::SETUP,
    };
    let host = crate::test_support::host(home.path());
    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), vec![adapter], host);
    assert!(engine.sync().unwrap().changed);
    // The missing directory is looked at again, and found missing again.
    assert!(!engine.sync().unwrap().changed, "nothing new is no change");
    std::fs::create_dir_all(&later).unwrap();
    assert!(engine.sync().unwrap().changed, "the directory now groups the conversation");
}

/// Codex, whose sessions folder the system refuses to list.
struct Refused;

impl SourceReader for Refused {
    fn discover(&self) -> catch_source::Discovery {
        let refused = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        catch_source::Discovery { files: Vec::new(), failures: vec![("/codex/sessions".into(), refused)] }
    }

    fn open(
        &self,
        _: &DiscoveredFile,
        _: Option<&catch_domain::Cursor>,
    ) -> std::io::Result<Option<Box<dyn catch_source::RecordStream + '_>>> {
        unreachable!("it lists no file")
    }

    fn strip_version(&self) -> u32 {
        1
    }

    fn watch_roots(&self) -> Vec<std::path::PathBuf> {
        Vec::new()
    }
}

/// The partial failure of ADR-0015 §5: a sync reads Claude Code's files and is refused Codex's, so
/// only Claude Code's time moves, and it is stored where the CLI, which cannot ask the app, reads it.
#[test]
fn a_sync_stores_when_it_last_read_every_file_of_each_agent() {
    fn codex(reader: impl SourceReader + 'static) -> SourceAdapter {
        SourceAdapter {
            id: AgentId("codex".into()),
            name: "Codex".into(),
            ..crate::test_support::adapter(reader, Prompts)
        }
    }
    let claude = || crate::test_support::adapter(Files(vec![("a", 100)], None), Prompts);
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let host = crate::test_support::host(home.path());
    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), vec![claude(), codex(Refused)], host);
    engine.sync().unwrap();
    let first = engine.reader().complete_reads().unwrap();
    assert_eq!(first.keys().collect::<Vec<_>>(), ["claude-code"]);

    engine.set_adapters(vec![claude(), codex(Files(Vec::new(), None))].into());
    assert!(!engine.sync().unwrap().changed, "a new time alone changes nothing the app lists");
    let second = engine.reader().complete_reads().unwrap();
    assert!(second["claude-code"] >= first["claude-code"]);
    assert_eq!(second.len(), 2, "now Codex was read in full too");
}

/// How many files a sync that only reads says it read.
fn files_read(progress: SyncProgress) -> u32 {
    match progress {
        SyncProgress::Reading { done, .. } => done,
        SyncProgress::Reindexing { .. } => panic!("nothing is parsed again"),
    }
}

/// Five files of a full batch each, `e` the newest and `a` the oldest.
fn five_files() -> Files {
    Files(vec![("a", 100), ("b", 200), ("c", 300), ("d", 400), ("e", 500)], None)
}

/// The sessions of `five_files` whose file the archive holds, newest first.
fn archived(engine: &Engine) -> Vec<&'static str> {
    let held = |session: &&str| {
        let path = format!("/{session}.jsonl");
        engine.reader().file(FileKey { agent: "claude-code", path: &path }).unwrap().is_some()
    };
    ["e", "d", "c", "b", "a"].into_iter().filter(held).collect()
}

#[test]
fn a_sync_gives_way_between_files_when_the_app_closes_and_the_next_one_reads_the_rest() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let adapter = crate::test_support::adapter(five_files(), Prompts);
    let host = crate::test_support::host(home.path());
    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), vec![adapter], host);
    let done = std::cell::Cell::new(0);
    let closing = || if done.get() == 2 { Waiting::Shutdown } else { Waiting::Nothing };
    let pass = engine.sync_until(|progress| done.set(files_read(progress)), closing).unwrap();
    assert_eq!(pass, SyncPass::Interrupted { changed: true });
    assert_eq!(archived(&engine), ["e", "d"], "it stops after the file it was reading");
    assert_eq!(engine.reader().sessions(None, None, false, 10).unwrap().total, 2, "what it read shows");
    assert_eq!(engine.runs(), &SyncRuns::default(), "no agent was read in full");
    assert!(engine.reader().complete_reads().unwrap().is_empty());
    // The pass the next sync finishes began before this moment: it holds what the agent had
    // written by then, not what it wrote while the pass waited.
    let paused = crate::now();
    while crate::now() <= paused {
        std::thread::yield_now();
    }

    let report = engine.sync().unwrap();
    // The next sync reads the files that remain; its report covers the whole pass.
    assert_eq!((report.files_seen, report.files_read), (5, 5));
    assert_eq!(engine.reader().sessions(None, None, false, 10).unwrap().total, 5);
    assert_ne!(engine.runs(), &SyncRuns::default(), "now every file was read");
    assert!(engine.reader().complete_reads().unwrap()["claude-code"] <= paused);
}

/// The files `Files` reads, counting how often they are listed and opened.
struct Counted {
    files: Files,
    listed: Arc<AtomicUsize>,
    opened: Arc<AtomicUsize>,
}

impl SourceReader for Counted {
    fn discover(&self) -> catch_source::Discovery {
        self.listed.fetch_add(1, Ordering::SeqCst);
        self.files.discover()
    }

    fn open(
        &self,
        file: &DiscoveredFile,
        cursor: Option<&catch_domain::Cursor>,
    ) -> std::io::Result<Option<Box<dyn catch_source::RecordStream + '_>>> {
        self.opened.fetch_add(1, Ordering::SeqCst);
        self.files.open(file, cursor)
    }

    fn strip_version(&self) -> u32 {
        1
    }

    fn watch_roots(&self) -> Vec<PathBuf> {
        Vec::new()
    }
}

#[test]
fn a_sync_that_gave_way_goes_on_from_the_file_it_stopped_at() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (listed, opened) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
    let reader = Counted { files: five_files(), listed: Arc::clone(&listed), opened: Arc::clone(&opened) };
    let adapter = crate::test_support::adapter(reader, Prompts);
    let host = crate::test_support::host(home.path());
    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), vec![adapter], host);
    let done = std::cell::Cell::new(0);
    let edits_after_two = || if done.get() == 2 { Waiting::Edits } else { Waiting::Nothing };
    let first = engine.sync_until(|progress| done.set(files_read(progress)), edits_after_two).unwrap();
    assert_eq!(first, SyncPass::Interrupted { changed: true });

    let mut shown = Vec::new();
    let SyncPass::Finished(report) =
        engine.sync_until(|progress| shown.push(files_read(progress)), || Waiting::Nothing).unwrap()
    else {
        panic!("nothing waits, so the pass ends");
    };
    let counts = (listed.load(Ordering::SeqCst), opened.load(Ordering::SeqCst));
    assert_eq!(counts, (1, 5), "the files are listed once and each is opened once");
    assert_eq!(shown, [3, 4], "the progress goes on from where it was");
    assert_eq!((report.files_seen, report.files_read), (5, 5), "the report covers the whole pass");
    assert_eq!(engine.reader().sessions(None, None, false, 10).unwrap().total, 5);
}

#[test]
fn a_resumed_pass_says_it_changed_something_only_when_it_wrote_after_the_pause() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let host = crate::test_support::host(home.path());
    let older = Files(vec![("a", 100), ("b", 200), ("c", 300)], None);
    let mut engine = Engine::new(
        Writer::open(data.path()).unwrap(),
        vec![crate::test_support::adapter(older, Prompts)],
        host,
    );
    engine.sync().unwrap();
    engine.set_adapters(vec![crate::test_support::adapter(five_files(), Prompts)].into());
    // The two new files are read and announced; the pass gives way before the older ones.
    let done = std::cell::Cell::new(0);
    let edits_after_two = || if done.get() == 2 { Waiting::Edits } else { Waiting::Nothing };
    let first = engine.sync_until(|progress| done.set(files_read(progress)), edits_after_two).unwrap();
    assert_eq!(first, SyncPass::Interrupted { changed: true });

    let SyncPass::Finished(report) = engine.sync_until(|_| {}, || Waiting::Nothing).unwrap() else {
        panic!("nothing waits, so the pass ends");
    };
    assert!(!report.changed, "the rest of the pass wrote nothing the interrupted run did not announce");
    assert_eq!(engine.reader().sessions(None, None, false, 10).unwrap().total, 5);
}

/// `Files` in `cwd`, whose newest file the system refuses to read once `refuse` is set.
struct Refusing {
    files: Files,
    refuse: Arc<AtomicBool>,
}

impl SourceReader for Refusing {
    fn discover(&self) -> catch_source::Discovery {
        self.files.discover()
    }

    fn open(
        &self,
        file: &DiscoveredFile,
        cursor: Option<&catch_domain::Cursor>,
    ) -> std::io::Result<Option<Box<dyn catch_source::RecordStream + '_>>> {
        if self.refuse.load(Ordering::SeqCst) && file.path.ends_with("e.jsonl") {
            return Err(std::io::ErrorKind::PermissionDenied.into());
        }
        self.files.open(file, cursor)
    }

    fn strip_version(&self) -> u32 {
        1
    }

    fn watch_roots(&self) -> Vec<PathBuf> {
        Vec::new()
    }
}

#[test]
fn excluding_a_directory_while_a_pass_is_paused_drops_what_it_found_there() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let secret = home.path().join("secret");
    let cwd = secret.join("app").to_string_lossy().into_owned();
    let refuse = Arc::new(AtomicBool::new(false));
    let files = Files(vec![("c", 300), ("d", 400), ("e", 500)], Some(cwd));
    let reader = Refusing { files, refuse: Arc::clone(&refuse) };
    let host = crate::test_support::host(home.path());
    let adapter = crate::test_support::adapter(reader, Prompts);
    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), vec![adapter], host);
    engine.sync().unwrap();
    // The newest file cannot be read any more; the pass gives way right after trying it.
    refuse.store(true, Ordering::SeqCst);
    let asked = std::cell::Cell::new(0);
    let closing_after_one = || {
        asked.set(asked.get() + 1);
        if asked.get() > 1 { Waiting::Shutdown } else { Waiting::Nothing }
    };
    assert!(matches!(engine.sync_until(|_| {}, closing_after_one).unwrap(), SyncPass::Interrupted { .. }));

    engine.edit(|edit| edit.exclude_dir(&secret)).unwrap();
    let report = engine.sync().unwrap();
    assert_eq!(report.failures, [], "a file in the excluded directory is neither read nor reported");
}

#[test]
fn waiting_changes_end_a_sync_only_once_it_wrote_something_so_an_import_moves_on() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let adapter = crate::test_support::adapter(five_files(), Prompts);
    let host = crate::test_support::host(home.path());
    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), vec![adapter], host);
    let first = engine.sync_until(|_| {}, || Waiting::Edits).unwrap();
    assert_eq!(first, SyncPass::Interrupted { changed: true }, "the changes run before the import ends");
    // Changes that keep coming still let each sync write something before it gives way.
    let mut passes = 1;
    while let SyncPass::Interrupted { changed } = engine.sync_until(|_| {}, || Waiting::Edits).unwrap() {
        assert!(changed, "a sync gave way to changes before it wrote anything");
        passes += 1;
        assert!(passes <= 12, "an import that gives way to every change still ends");
    }
    assert_eq!(archived(&engine), ["e", "d", "c", "b", "a"]);
    assert_eq!(engine.reader().sessions(None, None, false, 10).unwrap().total, 5);
}

/// The prompts as a newer parser reads them, which indexes the archive again.
struct Reparsed;

impl catch_source::SourceParser for Reparsed {
    fn parse_version(&self) -> u32 {
        2
    }

    fn parse(&self, record: &str) -> catch_domain::ParsedRecord {
        catch_source::SourceParser::parse(&Prompts, record)
    }
}

#[test]
fn indexing_the_archive_again_gives_way_between_files_when_the_app_closes() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let host = crate::test_support::host(home.path());
    let adapter = crate::test_support::adapter(five_files(), Prompts);
    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), vec![adapter], host);
    engine.sync().unwrap();
    engine.set_adapters(vec![crate::test_support::adapter(five_files(), Reparsed)].into());
    let reindexed = std::cell::Cell::new(0);
    let on_batch = |progress| {
        if let SyncProgress::Reindexing { done, .. } = progress {
            reindexed.set(done);
        }
    };
    let closing_after_two = || if reindexed.get() == 2 { Waiting::Shutdown } else { Waiting::Nothing };
    let pass = engine.sync_until(on_batch, closing_after_two).unwrap();
    assert!(matches!(pass, SyncPass::Interrupted { .. }), "{pass:?}");
    assert_eq!(engine.reader().pending_index_work().unwrap().len(), 3, "two files were indexed again");

    engine.sync().unwrap();
    assert!(engine.reader().pending_index_work().unwrap().is_empty());
    assert_eq!(engine.reader().sessions(None, None, false, 10).unwrap().total, 5);
}
