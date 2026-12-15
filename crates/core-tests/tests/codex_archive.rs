//! Syncs a recorded Codex conversation while Codex archives it and brings it back: it stays one
//! conversation in the project the user put it in, and lists leave it out while it is archived.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use catch_domain::{Cursor, FileRole, HostEnv};
use catch_engine::Engine;
use catch_source::{DiscoveredFile, Discovery, RecordStream, SourceAdapter, SourceReader};
use catch_store::Writer;

const VERSION: &str = "0.170.0";
const DAY: &str = "sessions/2026/11/20";
const NAME: &str = "rollout-2026-11-20T08-28-47-01a1f812-8d57-7393-87df-7cfc4fefbfb3.jsonl";
const SESSION: &str = "01a1f812-8d57-7393-87df-7cfc4fefbfb3";
const PROMPT: &str = "unittest discover";

struct Env {
    home: tempfile::TempDir,
    data: tempfile::TempDir,
}

impl Env {
    fn new() -> Self {
        Self { home: tempfile::tempdir().expect("temp dir"), data: tempfile::tempdir().expect("temp dir") }
    }

    fn codex(&self) -> PathBuf {
        self.home.path().join(".codex")
    }

    fn engine(&self) -> Engine {
        self.engine_listing(None)
    }

    fn assign_session(&self, project: &str) {
        // Give the sync a saved placement to preserve as the source file moves.
        let mut writer = Writer::open(self.data.path()).expect("the data directory opens");
        writer.assign_session("codex", SESSION, Some(project)).expect("the fixture placement is saved");
    }

    /// An engine whose Codex discovery also lists `gone`, as a walk that listed a rollout before
    /// Codex moved it does.
    fn engine_listing(&self, gone: Option<PathBuf>) -> Engine {
        let host = HostEnv { home: self.home.path().to_owned(), vars: Default::default() };
        let writer = Writer::open(self.data.path()).expect("the data directory opens");
        let mut adapters = catch_registry::adapters(&host);
        if let Some(gone) = gone {
            let at = adapters.iter().position(|a| a.id.as_str() == "codex").expect("Codex is a source");
            let codex = adapters.remove(at);
            let reader = Box::new(Listed { reader: codex.reader, gone });
            adapters.insert(at, SourceAdapter { reader, ..codex });
        }
        Engine::new(writer, adapters, host)
    }

    /// Puts the recorded rollout at `dir` (relative to the Codex home), as Codex writes it.
    fn place(&self, dir: &str) -> PathBuf {
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/codex").join(VERSION);
        let to = self.codex().join(dir);
        fs::create_dir_all(&to).expect("the directory is created");
        let to = to.join(NAME);
        fs::copy(fixture.join(DAY).join(NAME), &to).expect("the fixture is copied");
        to
    }

    /// Moves the rollout as Codex does when the user archives or unarchives the conversation.
    fn move_to(&self, from: &Path, dir: &str) -> PathBuf {
        let to = self.codex().join(dir);
        fs::create_dir_all(&to).expect("the directory is created");
        let to = to.join(NAME);
        fs::rename(from, &to).expect("the rollout moves");
        to
    }
}

/// A reader that also lists a file it no longer finds.
struct Listed {
    reader: Box<dyn SourceReader>,
    gone: PathBuf,
}

impl SourceReader for Listed {
    fn discover(&self) -> Discovery {
        let mut found = self.reader.discover();
        let path = self.gone.clone();
        found.files.push(DiscoveredFile {
            path,
            role: FileRole::Main,
            modified: None,
            size: None,
            archived: false,
        });
        found
    }

    fn open(
        &self,
        file: &DiscoveredFile,
        cursor: Option<&Cursor>,
    ) -> io::Result<Option<Box<dyn RecordStream + '_>>> {
        self.reader.open(file, cursor)
    }

    fn strip_version(&self) -> u32 {
        self.reader.strip_version()
    }

    fn watch_roots(&self) -> Vec<PathBuf> {
        self.reader.watch_roots()
    }

    fn source_path(&self, path: &Path) -> io::Result<PathBuf> {
        self.reader.source_path(path)
    }

    fn moved_from(&self, path: &Path) -> Vec<PathBuf> {
        self.reader.moved_from(path)
    }
}

/// Whether the conversation is archived, and where the default lists, the list that shows
/// archived conversations and the search find it.
#[derive(Debug, PartialEq)]
struct Seen {
    archived: bool,
    in_projects: bool,
    in_sessions: bool,
    in_all_sessions: bool,
    in_search: bool,
}

fn seen(engine: &Engine, project_id: &str) -> Seen {
    let reader = engine.reader();
    let summary = reader.session("codex", SESSION).expect("readable").expect("the conversation is indexed");
    assert_eq!(summary.project_id, project_id);
    let listed = |archived| {
        let page = reader.sessions(Some(project_id), None, archived, 50).expect("readable");
        assert_eq!(page.total as usize, page.sessions.len());
        page.sessions.iter().any(|s| s.session_id == SESSION && s.archived == summary.archived)
    };
    Seen {
        archived: summary.archived,
        in_projects: reader
            .projects()
            .expect("readable")
            .iter()
            .any(|p| p.id == project_id && p.session_count == 1),
        in_sessions: listed(false),
        in_all_sessions: listed(true),
        in_search: reader
            .search(PROMPT, 10)
            .expect("readable")
            .iter()
            .any(|hit| hit.session.session_id == SESSION),
    }
}

const SHOWN: Seen =
    Seen { archived: false, in_projects: true, in_sessions: true, in_all_sessions: true, in_search: true };
const ARCHIVED: Seen =
    Seen { archived: true, in_projects: false, in_sessions: false, in_all_sessions: true, in_search: false };

#[test]
fn an_archived_conversation_is_read_but_listed_only_when_asked() {
    let env = Env::new();
    env.place("archived_sessions");
    let mut engine = env.engine();
    let report = engine.sync().unwrap();
    assert_eq!((report.files_read, report.failures.len()), (1, 0));
    let project = engine.reader().session("codex", SESSION).unwrap().unwrap().project_id;
    assert_eq!(seen(&engine, &project), ARCHIVED);

    // The archive keeps the state, so an index built again from it agrees.
    drop(engine);
    for file in ["index.db", "index.db-wal", "index.db-shm"] {
        let _ = fs::remove_file(env.data.path().join(file));
    }
    let mut engine = env.engine();
    engine.sync().unwrap();
    assert_eq!(seen(&engine, &project), ARCHIVED);
    // The archive filter hides the conversation's prompts, not the files it wrote.
    let files = engine.reader().searchable_files().unwrap();
    assert!(
        files
            .iter()
            .any(|file| file.path.ends_with("notes.py") && file.session_id == SESSION && !file.hidden),
        "{files:?}"
    );
}

#[test]
fn archiving_and_unarchiving_keep_one_conversation_where_the_user_put_it() {
    let env = Env::new();
    let current = env.place(DAY);
    let project = env.home.path().join("chosen").to_string_lossy().into_owned();
    env.assign_session(&project);
    let mut engine = env.engine();
    engine.sync().unwrap();
    assert_eq!(seen(&engine, &project), SHOWN);
    assert_eq!(codex_counts(&engine), (1, 1));

    let archived = env.move_to(&current, "archived_sessions");
    let report = engine.sync().unwrap();
    // Nothing was appended, so nothing is read again, and the moved file is not a second one.
    assert_eq!((report.files_seen, report.files_read, report.records_added), (1, 0, 0));
    assert_eq!(codex_counts(&engine), (1, 1));
    assert_eq!(seen(&engine, &project), ARCHIVED);

    env.move_to(&archived, DAY);
    let report = engine.sync().unwrap();
    assert_eq!((report.files_seen, report.files_read), (1, 0));
    assert_eq!(codex_counts(&engine), (1, 1));
    assert_eq!(seen(&engine, &project), SHOWN);
}

#[test]
fn a_rollout_moved_while_discovery_walks_is_still_one_conversation() {
    let env = Env::new();
    let current = env.place(DAY);
    let mut engine = env.engine();
    engine.sync().unwrap();
    let project = engine.reader().session("codex", SESSION).unwrap().unwrap().project_id;
    drop(engine);

    // Codex archived the conversation after discovery listed sessions/ and before it listed
    // archived_sessions/: both paths are listed, but only the new one is on disk.
    env.move_to(&current, "archived_sessions");
    let mut engine = env.engine_listing(Some(current));
    let report = engine.sync().unwrap();
    assert_eq!((report.files_read, report.records_added), (0, 0));
    assert!(report.failures.is_empty(), "{:?}", report.failures);
    assert_eq!(codex_counts(&engine), (1, 1));
    assert_eq!(seen(&engine, &project), ARCHIVED);
}

#[test]
fn a_compressed_rollout_is_imported_and_its_original_history_is_readable() {
    let env = Env::new();
    let plain = env.place(DAY);
    let mut engine = env.engine();
    engine.sync().unwrap();
    let adapters =
        catch_registry::adapters(&HostEnv { home: env.home.path().into(), vars: Default::default() });
    let history = catch_engine::history::read;
    let detail = catch_engine::history::detail;
    let original = history(&adapters, engine.reader(), "codex", SESSION).unwrap();
    assert!(original.source_available);
    let entry = original.entries.iter().find(|entry| entry.id.starts_with("source/")).unwrap();
    let output = detail(&adapters, engine.reader(), "codex", SESSION, &entry.id).unwrap();
    assert!(!output.raw.is_empty());

    let compressed = compress(&plain);
    fs::remove_file(&plain).unwrap();

    // An existing index keeps its records and its original-history locators across compression.
    let report = engine.sync().unwrap();
    assert_eq!((report.files_seen, report.records_added, report.files_rewritten), (1, 0, 0));
    assert!(report.failures.is_empty(), "{:?}", report.failures);
    assert_eq!(codex_counts(&engine), (1, 1));
    let decoded = history(&adapters, engine.reader(), "codex", SESSION).unwrap();
    assert!(decoded.source_available);
    assert_eq!(decoded.entries.len(), original.entries.len());
    assert!(decoded.entries.iter().any(|item| item.id == entry.id));
    assert_eq!(detail(&adapters, engine.reader(), "codex", SESSION, &entry.id).unwrap(), output);

    // A fresh Catch index can import the same file without ever seeing a plain rollout.
    let fresh_env = Env { data: tempfile::tempdir().unwrap(), ..env };
    let mut fresh = fresh_env.engine();
    let report = fresh.sync().unwrap();
    assert!(report.records_added > 0);
    assert!(report.failures.is_empty(), "{:?}", report.failures);
    assert_eq!(codex_counts(&fresh), (1, 1));
    let project = fresh.reader().session("codex", SESSION).unwrap().unwrap().project_id;
    assert_eq!(seen(&fresh, &project), SHOWN);
    assert!(compressed.is_file());
    assert!(!plain.exists());
}

#[test]
fn both_encodings_and_moves_keep_one_file_and_resume_from_its_cursor() {
    let env = Env::new();
    let plain = env.place(DAY);
    let compressed = plain.with_extension("jsonl.zst");
    fs::write(&compressed, b"stale compressed copy").unwrap();
    let project = env.home.path().join("chosen").to_string_lossy().into_owned();
    env.assign_session(&project);
    let mut engine = env.engine();
    let report = engine.sync().unwrap();
    assert_eq!((report.files_seen, report.files_read), (1, 1));
    assert!(report.failures.is_empty(), "{:?}", report.failures);

    let raw = fs::read(&plain).unwrap();
    compress(&plain);
    fs::remove_file(&plain).unwrap();
    let archived_dir = env.codex().join("archived_sessions");
    fs::create_dir(&archived_dir).unwrap();
    let archived = archived_dir.join(compressed.file_name().unwrap());
    fs::rename(compressed, &archived).unwrap();
    let report = engine.sync().unwrap();
    assert_eq!((report.files_seen, report.records_added, report.files_rewritten), (1, 0, 0));
    assert!(report.failures.is_empty(), "{:?}", report.failures);
    assert_eq!(seen(&engine, &project), ARCHIVED);

    // With the same compressed file still present, the source cursor skips decoding on a later sync.
    drop(engine);
    let mut engine = env.engine();
    assert_eq!(engine.sync().unwrap().files_read, 0);

    fs::remove_file(archived).unwrap();
    let mut restored = raw;
    restored.extend_from_slice(
        b"{\"type\":\"event_msg\",\"payload\":{\"type\":\"user_message\",\"message\":\"one new prompt\"}}\n",
    );
    fs::write(&plain, restored).unwrap();
    let report = engine.sync().unwrap();
    assert_eq!((report.files_seen, report.records_added, report.files_rewritten), (1, 1, 0));
    assert!(report.failures.is_empty(), "{:?}", report.failures);
    assert_eq!(seen(&engine, &project), SHOWN);
    assert_eq!(codex_counts(&engine), (1, 1));
}

fn compress(plain: &Path) -> PathBuf {
    let compressed = plain.with_extension("jsonl.zst");
    let data = zstd::stream::encode_all(fs::File::open(plain).expect("fixture opens"), 3)
        .expect("fixture compresses");
    fs::write(&compressed, data).expect("compressed fixture is written");
    compressed
}

/// The Codex files and conversations the archive holds.
fn codex_counts(engine: &Engine) -> (u32, u32) {
    let counts = engine.reader().source_counts().expect("readable");
    let codex = counts.iter().find(|c| c.agent.as_str() == "codex").expect("Codex is a source");
    (codex.files, codex.sessions)
}
