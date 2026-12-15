use super::*;
use std::collections::HashMap;
use std::io;
use std::path::PathBuf;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering},
};
use std::time::{Duration, UNIX_EPOCH};

use catch_domain::{AgentId, Cursor, Event, FileRole, Fingerprint, HostEnv, ParsedRecord};
use catch_source::{Discovery, ReadBatch, RecordStream, SourceAdapter, SourceParser, SourceReader};
use catch_store::Writer;

#[derive(Clone)]
struct Inputs {
    root: PathBuf,
    generation: Arc<AtomicU64>,
    reads: Arc<Mutex<HashMap<PathBuf, usize>>>,
    parser_calls: Arc<AtomicUsize>,
    fixed_parser: Arc<AtomicBool>,
    parser_version: Arc<AtomicU32>,
}

impl Inputs {
    fn new(root: &Path) -> Self {
        std::fs::create_dir(root.join("project")).unwrap();
        Self {
            root: root.into(),
            generation: Arc::new(AtomicU64::new(1)),
            reads: Arc::default(),
            parser_calls: Arc::default(),
            fixed_parser: Arc::default(),
            parser_version: Arc::new(AtomicU32::new(1)),
        }
    }
    fn record(&self, id: &str) -> String {
        serde_json::to_string(&ParsedRecord {
            session_id: Some(id.into()),
            cwd: Some(self.root.join("project").to_string_lossy().into()),
            at: Some(1),
            events: vec![Event::Prompt { text: format!("prompt for {id}") }],
            ..Default::default()
        })
        .unwrap()
    }
    fn write(&self, name: &str, data: &str) {
        std::fs::write(self.root.join(name), data).unwrap();
    }
    fn physical_path(&self, path: &Path) -> PathBuf {
        if path.exists() { path.to_owned() } else { path.with_extension("jsonl.zst") }
    }
    fn attempts(&self) -> usize {
        *self.reads.lock().unwrap().get(&self.root.join("bad")).unwrap_or(&0)
    }
    fn engine(&self) -> Engine {
        Engine::new(
            Writer::open(&self.root.join("data")).unwrap(),
            vec![SourceAdapter {
                id: AgentId("test".into()),
                name: "Test".into(),
                reader: Box::new(self.clone()),
                parser: Box::new(self.clone()),
                resume: None,
                setup: crate::test_support::SETUP,
            }],
            HostEnv { home: self.root.clone(), vars: Default::default() },
        )
    }
    fn quarantined(&self, engine: &Engine, stage: QuarantineStage) -> bool {
        engine
            .reader()
            .file_quarantine(FileKey { agent: "test", path: &self.root.join("bad").to_string_lossy() }, stage)
            .unwrap()
            .is_some()
    }
}

impl SourceReader for Inputs {
    fn discover(&self) -> Discovery {
        Discovery {
            files: ["bad", "healthy"]
                .into_iter()
                .map(|name| self.root.join(name))
                .filter(|path| self.physical_path(path).exists())
                .map(|path| DiscoveredFile {
                    size: std::fs::metadata(self.physical_path(&path)).ok().map(|meta| meta.len()),
                    path,
                    role: FileRole::Main,
                    archived: false,
                    modified: Some(UNIX_EPOCH + Duration::from_secs(self.generation.load(Ordering::Relaxed))),
                })
                .collect(),
            failures: Vec::new(),
        }
    }
    fn open(
        &self,
        file: &DiscoveredFile,
        cursor: Option<&Cursor>,
    ) -> io::Result<Option<Box<dyn RecordStream + '_>>> {
        *self.reads.lock().unwrap().entry(file.path.clone()).or_default() += 1;
        let data = std::fs::read_to_string(self.physical_path(&file.path))?;
        match data.as_str() {
            "PANIC_READER" => panic!("private panic payload sentinel"),
            "INVALID_DATA" => return Err(io::ErrorKind::InvalidData.into()),
            "UNEXPECTED_EOF" => return Err(io::ErrorKind::UnexpectedEof.into()),
            "PERMISSION_DENIED" => return Err(io::ErrorKind::PermissionDenied.into()),
            "STORAGE_FULL" => return Err(io::ErrorKind::StorageFull.into()),
            _ => {}
        }
        let generation = self.generation.load(Ordering::Relaxed) as i64;
        let rewritten = cursor.is_some_and(|cursor| cursor.modified != generation);
        let lines: Vec<_> = data.lines().map(str::to_owned).collect();
        let from = if rewritten { 0 } else { cursor.map_or(0, |cursor| cursor.offset as usize) };
        if from == lines.len() {
            return Ok(None);
        }
        Ok(Some(
            ReadBatch {
                cursor: Cursor {
                    offset: lines.len() as u64,
                    size: data.len() as u64,
                    modified: generation,
                    compressed: false,
                    fingerprint: Fingerprint { head: 0, head_len: 0, tail: 0, tail_len: 0 },
                },
                records: lines[from..].into(),
                rewritten,
            }
            .into_stream(),
        ))
    }
    fn source_exists(&self, path: &Path) -> io::Result<bool> {
        if path.file_name().is_some_and(|name| name == "policy-denied.jsonl.zst") {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        catch_source::files::SourceFiles::default().exists(path)
    }
    fn strip_version(&self) -> u32 {
        1
    }
    fn source_path(&self, path: &Path) -> io::Result<PathBuf> {
        if path == Path::new("resolver-panic") {
            panic!("private path resolution payload");
        }
        if path == Path::new("resolver-permission") {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(self.physical_path(path))
    }
    fn watch_roots(&self) -> Vec<PathBuf> {
        Vec::new()
    }
}

impl SourceParser for Inputs {
    fn parse_version(&self) -> u32 {
        self.parser_version.load(Ordering::Relaxed)
    }

    fn parse(&self, record: &str) -> ParsedRecord {
        if record == "PANIC_PARSE" {
            self.parser_calls.fetch_add(1, Ordering::Relaxed);
            assert!(self.fixed_parser.load(Ordering::Relaxed), "private panic payload sentinel");
            return ParsedRecord {
                session_id: Some("bad".into()),
                events: vec![Event::Prompt { text: "repaired second turn".into() }],
                ..Default::default()
            };
        }
        let mut parsed: ParsedRecord = serde_json::from_str(record).unwrap();
        // Later versions read prompts differently, so a parse with each version can be told apart.
        if self.parse_version() > 1 {
            for event in &mut parsed.events {
                if let Event::Prompt { text } = event {
                    text.push_str(" read again");
                }
            }
        }
        parsed
    }
}

#[test]
fn source_faults_persist_across_restarts_and_explicit_retry_releases_them() {
    for fault in ["PANIC_READER", "PANIC_PARSE", "INVALID_DATA", "UNEXPECTED_EOF"] {
        let dir = tempfile::tempdir().unwrap();
        let inputs = Inputs::new(dir.path());
        inputs.write("bad", fault);
        inputs.write("healthy", &inputs.record("healthy"));
        let mut engine = inputs.engine();
        let report = engine.sync().unwrap();
        assert_eq!(report.failures.len(), 1);
        assert!(report.failures[0].isolated());
        assert!(engine.reader().session("test", "healthy").unwrap().is_some());
        assert!(inputs.quarantined(&engine, QuarantineStage::Source));
        assert_eq!(inputs.attempts(), 1);
        engine.sync().unwrap();
        drop(engine);
        let mut engine = inputs.engine();
        engine.sync().unwrap();
        assert_eq!(inputs.attempts(), 1, "unchanged bad file must not run again after restart");
        inputs.write("bad", &inputs.record("bad"));
        engine.retry_quarantined_files().unwrap();
        assert!(engine.sync().unwrap().failures.is_empty());
        assert!(engine.reader().session("test", "bad").unwrap().is_some());
        assert!(!inputs.quarantined(&engine, QuarantineStage::Source));
        drop(engine);
        let archive = std::fs::read(dir.path().join("data/archive.db")).unwrap();
        assert!(
            !archive
                .windows(b"private panic payload sentinel".len())
                .any(|bytes| bytes == b"private panic payload sentinel")
        );
    }
}

#[test]
fn changed_source_versions_retry_without_an_explicit_request() {
    let dir = tempfile::tempdir().unwrap();
    let inputs = Inputs::new(dir.path());
    inputs.write("bad", "INVALID_DATA");
    let mut engine = inputs.engine();
    assert!(engine.sync().unwrap().failures[0].isolated());
    inputs.write("bad", &inputs.record("bad"));
    inputs.generation.fetch_add(1, Ordering::Relaxed);
    assert!(engine.sync().unwrap().failures.is_empty());
    assert_eq!(inputs.attempts(), 2);
    assert!(engine.reader().session("test", "bad").unwrap().is_some());
}

#[test]
fn archive_parser_faults_survive_missing_sources_and_retry_after_adapter_fix() {
    let dir = tempfile::tempdir().unwrap();
    let inputs = Inputs::new(dir.path());
    inputs.write("bad", &format!("{}\nPANIC_PARSE", inputs.record("bad")));
    inputs.write("healthy", &inputs.record("healthy"));
    let mut engine = inputs.engine();
    assert_eq!(engine.sync().unwrap().failures.len(), 1);
    assert!(inputs.quarantined(&engine, QuarantineStage::Archive));
    assert!(engine.reader().session("test", "healthy").unwrap().is_some());
    assert!(engine.reader().session("test", "bad").unwrap().is_none());
    assert_eq!(inputs.parser_calls.load(Ordering::Relaxed), 1);
    inputs.write("bad", &format!("{}\nPANIC_PARSE\n{}", inputs.record("bad"), inputs.record("bad")));
    engine.sync().unwrap();
    assert_eq!(
        inputs.parser_calls.load(Ordering::Relaxed),
        1,
        "an append cannot repair an earlier bad record"
    );
    std::fs::remove_file(dir.path().join("bad")).unwrap();
    drop(engine);
    // Quarantine is authoritative metadata, so an index rebuild does not retry the same
    // offending archive version even when the original source is no longer present.
    std::fs::remove_file(dir.path().join("data/index.db")).unwrap();
    inputs.fixed_parser.store(true, Ordering::Relaxed);
    let mut engine = inputs.engine();
    let report = engine.sync().unwrap();
    assert!(!dir.path().join("bad.jsonl.zst").exists());
    assert_eq!(
        report.failures[0].path,
        dir.path().join("bad"),
        "a deleted plain source must not be reported as a compressed file that never existed"
    );
    assert_eq!(inputs.parser_calls.load(Ordering::Relaxed), 1);
    engine.retry_quarantined_files().unwrap();
    assert!(engine.sync().unwrap().failures.is_empty());
    assert_eq!(engine.reader().session("test", "bad").unwrap().unwrap().turn_count, 3);
    assert!(engine.reader().pending_index_work().unwrap().is_empty());
    let calls = inputs.parser_calls.load(Ordering::Relaxed);
    assert!(calls > 1, "the retry parses the record again");
    engine.sync().unwrap();
    assert_eq!(inputs.parser_calls.load(Ordering::Relaxed), calls, "a later sync does not parse it again");
}

#[test]
fn a_new_parser_version_parses_the_archive_again_and_retries_isolated_files() {
    let dir = tempfile::tempdir().unwrap();
    let inputs = Inputs::new(dir.path());
    inputs.write("bad", &format!("{}\nPANIC_PARSE", inputs.record("bad")));
    inputs.write("healthy", &inputs.record("healthy"));
    let mut engine = inputs.engine();
    assert_eq!(engine.sync().unwrap().failures.len(), 1);
    // Both sources are gone, so only the archive can bring a parser fix to them.
    std::fs::remove_file(dir.path().join("bad")).unwrap();
    std::fs::remove_file(dir.path().join("healthy")).unwrap();
    inputs.fixed_parser.store(true, Ordering::Relaxed);
    engine.sync().unwrap();
    assert!(engine.reader().session("test", "bad").unwrap().is_none(), "the same version stays isolated");

    inputs.parser_version.store(2, Ordering::Relaxed);
    assert!(engine.sync().unwrap().failures.is_empty());
    assert_eq!(engine.reader().session("test", "bad").unwrap().unwrap().turn_count, 2);
    let found = engine.reader().search("healthy read again", 10).unwrap();
    assert_eq!(found.len(), 1, "the healthy file whose source is gone was parsed again");
    let calls = inputs.parser_calls.load(Ordering::Relaxed);
    engine.sync().unwrap();
    assert_eq!(inputs.parser_calls.load(Ordering::Relaxed), calls, "each version parses the archive once");
}

#[test]
fn rewritten_archived_files_retry_the_new_version() {
    let dir = tempfile::tempdir().unwrap();
    let inputs = Inputs::new(dir.path());
    inputs.write("bad", &format!("{}\nPANIC_PARSE", inputs.record("bad")));
    let mut engine = inputs.engine();
    engine.sync().unwrap();
    inputs.write("bad", &inputs.record("bad"));
    inputs.generation.fetch_add(1, Ordering::Relaxed);
    assert!(engine.sync().unwrap().failures.is_empty());
    assert!(!inputs.quarantined(&engine, QuarantineStage::Archive));
    assert_eq!(engine.reader().session("test", "bad").unwrap().unwrap().turn_count, 1);
}

#[test]
fn permission_and_storage_io_errors_are_not_quarantined() {
    for fault in ["PERMISSION_DENIED", "STORAGE_FULL"] {
        let dir = tempfile::tempdir().unwrap();
        let inputs = Inputs::new(dir.path());
        inputs.write("bad", fault);
        inputs.write("healthy", &inputs.record("healthy"));
        let mut engine = inputs.engine();
        for _ in 0..2 {
            let report = engine.sync().unwrap();
            assert_eq!(report.failures.len(), 1);
            assert!(!report.failures[0].isolated());
            assert!(!inputs.quarantined(&engine, QuarantineStage::Source));
        }
        assert_eq!(inputs.attempts(), 2);
        assert!(engine.reader().session("test", "healthy").unwrap().is_some());
    }
}

#[test]
fn exclusions_remove_known_file_faults_and_do_not_recreate_them() {
    for fault in ["PANIC_READER", "append"] {
        let dir = tempfile::tempdir().unwrap();
        let inputs = Inputs::new(dir.path());
        inputs.write("bad", &inputs.record("bad"));
        let mut engine = inputs.engine();
        engine.sync().unwrap();
        if fault == "append" {
            inputs.write("bad", &format!("{}\nPANIC_PARSE", inputs.record("bad")));
        } else {
            inputs.write("bad", fault);
        }
        assert!(engine.sync().unwrap().failures[0].isolated());
        let attempts = inputs.attempts();
        engine.edit(|edit| edit.exclude_dir(&dir.path().join("project"))).unwrap();
        for stage in [QuarantineStage::Source, QuarantineStage::Archive] {
            assert!(!inputs.quarantined(&engine, stage));
        }
        assert!(engine.sync().unwrap().failures.is_empty());
        assert_eq!(inputs.attempts(), attempts, "excluded content is not read again");
        assert!(engine.reader().session("test", "bad").unwrap().is_none());
        inputs.write("bad", &inputs.record("bad"));
        engine.edit(|edit| edit.include_dir(&dir.path().join("project"))).unwrap();
        assert!(engine.sync().unwrap().failures.is_empty());
        assert!(engine.reader().session("test", "bad").unwrap().is_some());
    }
}

#[test]
fn isolated_failures_show_resolved_paths_but_keep_the_logical_key() {
    for stage in [QuarantineStage::Source, QuarantineStage::Archive] {
        let dir = tempfile::tempdir().unwrap();
        let inputs = Inputs::new(dir.path());
        let contents = match stage {
            QuarantineStage::Source => "PANIC_READER".into(),
            QuarantineStage::Archive => format!("{}\nPANIC_PARSE", inputs.record("bad")),
        };
        inputs.write("bad.jsonl.zst", &contents);
        let logical = dir.path().join("bad");
        let physical = dir.path().join("bad.jsonl.zst");
        let mut engine = inputs.engine();
        for _ in 0..2 {
            let report = engine.sync().unwrap();
            assert_eq!(report.failures.len(), 1, "source/archive reports deduplicate by logical key");
            assert_eq!(report.failures[0].path, physical);
            assert_eq!(report.failures[0].logical_path, logical);
            assert!(inputs.quarantined(&engine, stage));
        }
        drop(engine);
        let mut engine = inputs.engine();
        assert_eq!(engine.sync().unwrap().failures[0].path, physical);
        // The archive skip first reports the .zst path, then the rewritten plain source is
        // imported in the same pass. Its logical key must remove that now-stale failure.
        inputs.write("bad", &inputs.record("bad"));
        inputs.generation.fetch_add(1, Ordering::Relaxed);
        assert!(engine.sync().unwrap().failures.is_empty());
        assert!(!inputs.quarantined(&engine, stage));
    }
}

#[test]
fn diagnostic_path_resolution_failures_fall_back_without_escaping_the_guard() {
    let dir = tempfile::tempdir().unwrap();
    let inputs = Inputs::new(dir.path());
    let engine = inputs.engine();
    for path in ["resolver-panic", "resolver-permission"] {
        let path = Path::new(path);
        assert_eq!(resolved_path(&engine.adapters[0], path), path);
    }
}

#[test]
fn diagnostic_resolution_uses_the_source_policy_for_an_existing_compressed_path() {
    let dir = tempfile::tempdir().unwrap();
    let inputs = Inputs::new(dir.path());
    inputs.write("policy-denied.jsonl.zst", "private");
    let engine = inputs.engine();
    let logical = dir.path().join("policy-denied");
    assert_eq!(resolved_path(&engine.adapters[0], &logical), logical);
}
