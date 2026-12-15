use super::{detail, detail_scoped, read, read_scoped};
use catch_domain::{AgentId, ChatKind, Cursor, FileRole, Fingerprint, HistoryItem, ParsedRecord};
use catch_source::{
    DiscoveredFile, Discovery, HistoryBranchOrigin, RecordStream, SourceAdapter, SourceParser, SourceReader,
};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

mod branches;
mod cached;
mod large;
mod read_model;
mod shared_projection;

pub const SETUP: catch_source::AgentSetup = catch_source::AgentSetup {
    config_variable: "CATCH_TEST_AGENT_HOME",
    default_config_directory: ".catch-test-agent",
    session_folders: &[],
    skills_folder: "skills",
    instruction_files: &[],
    project_marker_dirs: &[],
    cli: catch_source::cli::AgentCli {
        program: "catch-test-agent",
        override_variable: "CATCH_TEST_AGENT_PATH",
        cmd_shim: false,
        native_npm_package: None,
    },
    legacy_cli_override: None,
    install_url: "",
    sign_in_url: "",
    chat: None,
};

struct Parser(Arc<AtomicUsize>);
impl SourceParser for Parser {
    fn parse_version(&self) -> u32 {
        1
    }

    fn parse(&self, _: &str) -> ParsedRecord {
        ParsedRecord { session_id: Some("s".into()), cwd: Some("/work".into()), ..Default::default() }
    }
    fn history(&self, record: &str, id: &str) -> Vec<HistoryItem> {
        self.0.fetch_add(1, Ordering::Relaxed);
        let mut item = catch_source::history::item(id, ChatKind::Tool, String::new());
        if record != "{}" {
            catch_source::history::detail(&mut item, &serde_json::json!(record));
        }
        vec![item]
    }
}
struct ReaderStub;
impl SourceReader for ReaderStub {
    fn discover(&self) -> Discovery {
        Discovery::default()
    }
    fn open(&self, _: &DiscoveredFile, _: Option<&Cursor>) -> io::Result<Option<Box<dyn RecordStream + '_>>> {
        Ok(None)
    }
    fn strip_version(&self) -> u32 {
        1
    }
    fn watch_roots(&self) -> Vec<PathBuf> {
        Vec::new()
    }
}

#[test]
fn expanding_one_output_reads_one_record_and_rejects_stale_or_missing_sources() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("session.jsonl");
    let lines: Vec<_> = (0..200).map(|i| format!("output-{i:03}")).collect();
    let raw = lines.join("\r\n \t\r\n\r\n") + "\r\n";
    std::fs::write(&path, &raw).unwrap();
    let count = Arc::new(AtomicUsize::new(0));
    let parser = Parser(count.clone());
    let mut writer = catch_store::Writer::open(&dir.path().join("store")).unwrap();
    let retained = format!("echo {}", "x".repeat(2400));
    let cursor = Cursor {
        offset: raw.len() as u64,
        size: raw.len() as u64,
        modified: 1,
        compressed: false,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
    };
    writer
        .append(
            catch_store::FileKey { agent: "test", path: path.to_str().unwrap() },
            FileRole::Main,
            &cursor,
            &vec![retained.clone(); lines.len()],
            1,
        )
        .unwrap();
    for work in writer.reader().pending_index_work().unwrap() {
        let records: Vec<_> = lines.iter().enumerate().map(|(i, r)| (i as u64, parser.parse(r))).collect();
        writer.apply_index(&work, &records, lines.len() as u64).unwrap();
    }
    let adapters = [SourceAdapter {
        id: AgentId("test".into()),
        name: "Test".into(),
        reader: Box::new(ReaderStub),
        parser: Box::new(parser),
        resume: None,
        setup: SETUP,
    }];
    let history = read(&adapters, writer.reader(), "test", "s").unwrap();
    assert_eq!(history.entries.len(), 200);
    let id = &history.entries[123].id;
    count.store(0, Ordering::Relaxed);
    assert_eq!(detail(&adapters, writer.reader(), "test", "s", id).unwrap().raw, lines[123]);
    assert_eq!(count.load(Ordering::Relaxed), 1);
    std::fs::write(&path, raw.replace("output-123", "edited-123")).unwrap();
    assert!(detail(&adapters, writer.reader(), "test", "s", id).is_err());
    std::fs::remove_file(&path).unwrap();
    assert!(detail(&adapters, writer.reader(), "test", "s", id).is_err());
    let archived = read(&adapters, writer.reader(), "test", "s").unwrap();
    assert!(!archived.source_available);
    assert_eq!(archived.entries.len(), 200);
    assert_eq!(archived.entries[0].text, retained);
    assert_eq!(archived.entries[0].detail_bytes, 0);
    assert_eq!(archived.entries[0].preview_truncated, Some(false));
}
