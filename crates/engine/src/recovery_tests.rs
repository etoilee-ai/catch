//! Persisted commit boundaries and replay from the archive, without any surviving source file.

use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

use catch_domain::{Cursor, Event, FileRole, Fingerprint, ParsedRecord, ProjectEdit};
use catch_source::{DiscoveredFile, Discovery, RecordStream, SourceParser, SourceReader};
use catch_store::FileKey;

use crate::{AgentId, Engine, HostEnv, SourceAdapter, Writer};

struct Gone(bool);

impl SourceReader for Gone {
    fn discover(&self) -> Discovery {
        assert!(!self.0, "a terminal archive error must fence the next sync");
        Discovery { files: Vec::new(), failures: Vec::new() }
    }

    fn open(&self, _: &DiscoveredFile, _: Option<&Cursor>) -> io::Result<Option<Box<dyn RecordStream + '_>>> {
        panic!("recovery must not need deleted source files")
    }

    fn strip_version(&self) -> u32 {
        1
    }
    fn watch_roots(&self) -> Vec<PathBuf> {
        Vec::new()
    }
}

struct Archived;

impl SourceParser for Archived {
    fn parse_version(&self) -> u32 {
        1
    }

    fn parse(&self, record: &str) -> ParsedRecord {
        serde_json::from_str(record).unwrap()
    }
}

fn archive(dir: &Path) -> Writer {
    let mut writer = Writer::open(&dir.join("data")).unwrap();
    let project = dir.join("project");
    let records: Vec<_> = ["recover this prompt", "second turn"]
        .into_iter()
        .enumerate()
        .map(|(n, text)| {
            serde_json::to_string(&ParsedRecord {
                session_id: Some("retained".into()),
                at: Some(1000 + n as i64),
                cwd: Some(project.to_string_lossy().into()),
                events: vec![Event::Prompt { text: text.into() }],
                ..Default::default()
            })
            .unwrap()
        })
        .collect();
    let path = dir.join("deleted.jsonl").to_string_lossy().into_owned();
    writer
        .append(
            FileKey { agent: "test", path: &path },
            FileRole::Main,
            &Cursor {
                offset: 2,
                fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
                size: 2,
                modified: 0,
                compressed: false,
            },
            &records,
            1,
        )
        .unwrap();
    writer
}

fn setup(dir: &Path) {
    std::fs::create_dir_all(dir.join("project/.git")).unwrap();
    std::fs::write(dir.join("deleted.jsonl"), "source exists only until the archive commit").unwrap();
}

fn engine(dir: &Path) -> Engine {
    let adapter = SourceAdapter {
        id: AgentId("test".into()),
        name: "Test".into(),
        reader: Box::new(Gone(false)),
        parser: Box::new(Archived),
        resume: None,
        setup: crate::test_support::SETUP,
    };
    Engine::new(
        Writer::open(&dir.join("data")).unwrap(),
        vec![adapter],
        HostEnv { home: dir.to_path_buf(), vars: Default::default() },
    )
}

fn assert_recovered(engine: &mut Engine) {
    let report = engine.sync().unwrap();
    assert_eq!((report.files_seen, report.records_added), (0, 0));
    assert!(engine.reader().pending_index_work().unwrap().is_empty());
    let session = engine.reader().session("test", "retained").unwrap().unwrap();
    assert_eq!(session.first_prompt.as_deref(), Some("recover this prompt"));
    assert_eq!(session.turn_count, 2);
    assert_eq!(engine.reader().search("recover", 10).unwrap().len(), 1);
}

#[test]
fn a_process_exit_after_archive_commit_is_caught_up_once_after_restart() {
    if let Some(dir) = std::env::var_os("CATCH_TEST_RECOVERY_DIR") {
        let _writer = archive(Path::new(&dir));
        // The OS releases the writer lock; no connection destructor checkpoints the committed WAL.
        std::process::exit(77);
    }
    let dir = tempfile::tempdir().unwrap();
    setup(dir.path());
    let status = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "recovery_tests::a_process_exit_after_archive_commit_is_caught_up_once_after_restart",
        ])
        .env("CATCH_TEST_RECOVERY_DIR", dir.path())
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(77));
    std::fs::remove_file(dir.path().join("deleted.jsonl")).unwrap();
    let mut first = engine(dir.path());
    assert_recovered(&mut first);
    drop(first);
    let mut again = engine(dir.path());
    assert_recovered(&mut again);
}

#[test]
fn a_corrupt_index_replays_deleted_sources_after_another_restart_and_keeps_settings() {
    let dir = tempfile::tempdir().unwrap();
    setup(dir.path());
    let mut writer = archive(dir.path());
    let project = dir.path().join("project").to_string_lossy().into_owned();
    writer
        .edit_project(&project, &ProjectEdit { name: Some("kept name".into()), ..Default::default() })
        .unwrap();
    let excluded = dir.path().join("private").to_string_lossy().into_owned();
    writer.exclude_dir(&excluded, 1000).unwrap();
    writer.finish_first_run(1000).unwrap();
    drop(writer);
    let mut first = engine(dir.path());
    assert_recovered(&mut first);
    drop(first);
    std::fs::remove_file(dir.path().join("deleted.jsonl")).unwrap();
    std::fs::write(dir.path().join("data/index.db"), b"damaged index header").unwrap();
    // Recovery can complete before the process gets as far as the next sync.
    drop(Writer::open(&dir.path().join("data")).unwrap());
    let mut recovered = engine(dir.path());
    assert_recovered(&mut recovered);
    assert_eq!(recovered.reader().projects().unwrap()[0].name, "kept name");
    assert_eq!(recovered.reader().excluded_dirs().unwrap(), [excluded]);
    assert!(recovered.reader().first_run_done().unwrap());
    drop(recovered);
    assert_recovered(&mut engine(dir.path()));
}

#[test]
fn a_corrupt_compressed_archive_block_stops_sync_and_fences_the_next_attempt() {
    let dir = tempfile::tempdir().unwrap();
    // macOS temp directories include /var -> /private/var. Exercise SQLite's resolved paths
    // on other Unix hosts too; diagnostics can name the same database through either spelling.
    #[cfg(unix)]
    let dir = {
        let alias_root = tempfile::tempdir().unwrap();
        let alias = alias_root.path().join("linked");
        std::os::unix::fs::symlink(dir.path(), &alias).unwrap();
        (dir, alias_root, alias)
    };
    #[cfg(unix)]
    let dir = dir.2.as_path();
    #[cfg(not(unix))]
    let dir = dir.path();
    setup(dir);
    let mut writer = archive(dir);
    let large = "x".repeat(70_000);
    let cursor = Cursor {
        offset: 3,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
        size: 3,
        modified: 0,
        compressed: false,
    };
    let source = dir.join("deleted.jsonl").to_string_lossy().into_owned();
    writer.append(FileKey { agent: "test", path: &source }, FileRole::Main, &cursor, &[large], 1).unwrap();
    drop(writer);
    let archive_path = dir.join("data/archive.db");
    let mut bytes = std::fs::read(&archive_path).unwrap();
    let magic = [0x28, 0xb5, 0x2f, 0xfd];
    let offset = bytes.windows(magic.len()).position(|window| window == magic).unwrap();
    bytes[offset] ^= 1;
    std::fs::write(&archive_path, &bytes).unwrap();
    // SQLite's pages are valid, so writer preflight succeeds; decoding the pending block fails.
    let mut engine = engine(dir);
    let error = engine.sync().unwrap_err();
    assert!(
        matches!(&error, crate::EngineError::Store(catch_store::StoreError::Damaged { path })
            if path.canonicalize().unwrap() == archive_path.canonicalize().unwrap()),
        "expected archive damage, got {error:?}"
    );
    engine.set_adapters(
        vec![SourceAdapter {
            id: AgentId("test".into()),
            name: "Test".into(),
            reader: Box::new(Gone(true)),
            parser: Box::new(Archived),
            resume: None,
            setup: crate::test_support::SETUP,
        }]
        .into(),
    );
    assert!(matches!(engine.sync(), Err(crate::EngineError::Store(catch_store::StoreError::Damaged { .. }))));
    drop(engine);
    assert_eq!(std::fs::read(&archive_path).unwrap(), bytes);
}

#[test]
fn damage_first_discovered_by_a_query_rebuilds_from_archive_during_sync() {
    let dir = tempfile::tempdir().unwrap();
    setup(dir.path());
    drop(archive(dir.path()));
    assert_recovered(&mut engine(dir.path()));
    std::fs::remove_file(dir.path().join("deleted.jsonl")).unwrap();
    let index = dir.path().join("data/index.db");
    let mut bytes = std::fs::read(&index).unwrap();
    let prompt = b"recover this prompt";
    let row = bytes.windows(prompt.len()).position(|window| window == prompt).unwrap();
    let page_size = usize::from(u16::from_be_bytes([bytes[16], bytes[17]]));
    let page = row / page_size * page_size;
    // The first copy is in the session row, before message/FTS pages. Break the b-tree header,
    // leaving both the database header and the migration table intact.
    assert!(page > 0);
    assert_eq!(bytes[page], 0x0d);
    bytes[page] = 0xff;
    std::fs::write(&index, bytes).unwrap();
    let mut engine = engine(dir.path());
    assert!(engine.reader().projects().is_err());
    assert_recovered(&mut engine);
    assert_recovered(&mut engine);
}

#[test]
fn an_unavailable_index_fences_future_sync_until_the_writer_is_reopened() {
    let dir = tempfile::tempdir().unwrap();
    let mut engine = engine(dir.path());
    assert!(!engine.recover_store_error(&catch_store::StoreError::RestartRequired).unwrap());
    engine.set_adapters(
        vec![SourceAdapter {
            id: AgentId("test".into()),
            name: "Test".into(),
            reader: Box::new(Gone(true)),
            parser: Box::new(Archived),
            resume: None,
            setup: crate::test_support::SETUP,
        }]
        .into(),
    );
    assert!(matches!(
        engine.sync(),
        Err(crate::EngineError::Store(catch_store::StoreError::RestartRequired))
    ));
}

#[test]
fn search_only_damage_reported_by_a_reader_is_repaired_by_the_existing_writer() {
    let dir = tempfile::tempdir().unwrap();
    setup(dir.path());
    drop(archive(dir.path()));
    assert_recovered(&mut engine(dir.path()));
    std::fs::remove_file(dir.path().join("deleted.jsonl")).unwrap();
    let index = dir.path().join("data/index.db");
    let mut bytes = std::fs::read(&index).unwrap();
    // The final copy of this token is in an FTS segment, after session/message pages: the app's
    // prompt index or `catch search`'s message index, whichever was written last.
    let token = b"recover";
    let offset = bytes.windows(token.len()).rposition(|word| word == token).unwrap();
    let page_size = usize::from(u16::from_be_bytes([bytes[16], bytes[17]]));
    let page = offset / page_size * page_size;
    assert!(page > 0);
    assert_eq!(bytes[page], 0x0d);
    bytes[page] = 0xff;
    std::fs::write(&index, bytes).unwrap();

    let mut engine = engine(dir.path());
    engine.sync().unwrap(); // Ordinary sync never visits this search-only page.
    assert!(engine.reader().pending_index_work().unwrap().is_empty());
    let reader = catch_store::Reader::open(&dir.path().join("data")).unwrap();
    let searched = reader
        .search("recover", 10)
        .map(drop)
        .and_then(|()| reader.find_conversations("recover", 10, str::to_owned).map(drop));
    let error = crate::EngineError::from(searched.unwrap_err());
    let request = catch_store::RecoveryRequest::from_error(&error).unwrap();
    assert_eq!(request, catch_store::RecoveryRequest::CheckDatabases);
    drop(reader);
    assert!(engine.recover_from_reader(&request).unwrap());
    assert_recovered(&mut engine);
}
