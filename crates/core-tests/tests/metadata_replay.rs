use std::path::Path;

use catch_domain::{Counted, Cursor, Event, FileRole, Fingerprint, HostEnv, ParsedRecord};
use catch_engine::Engine;
use catch_source::{SourceAdapter, SourceParser};
use catch_store::{FileKey, IndexWork, Writer};
use serde_json::Value;

/// Archives `records` as one Claude Code file and indexes them as an older parser did, which
/// reported each record as the unknown type `legacy` gives. The agent has since deleted the file,
/// so only the archive can be parsed again.
fn indexed_by_an_older_parser(
    data: &Path,
    home: &Path,
    records: &[String],
    parser_version: u32,
    legacy: impl Fn(&Value) -> Event,
) -> IndexWork {
    let host = HostEnv { home: home.into(), vars: Default::default() };
    let adapters = catch_registry::adapters(&host);
    let source = adapters
        .iter()
        .find(|source| source.id.as_str() == "claude-code")
        .expect("Claude Code is registered");
    let path = home.join(".claude/projects/demo/history-metadata.jsonl");
    assert!(!path.exists());
    let mut writer = Writer::open(data).expect("open the isolated store");
    let cursor = Cursor {
        offset: 1,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
        size: 1,
        modified: 0,
        compressed: false,
    };
    writer
        .append(
            FileKey { agent: "claude-code", path: &path.to_string_lossy() },
            FileRole::Main,
            &cursor,
            records,
            source.reader.strip_version(),
        )
        .expect("archive the records");
    let pending = writer.reader().pending_index_work().expect("read index work").remove(0);
    let legacy: Vec<_> = records
        .iter()
        .enumerate()
        .map(|(seq, record)| {
            let mut parsed = source.parser.parse(record);
            parsed.events = vec![legacy(&serde_json::from_str(record).expect("records are JSON"))];
            (seq as u64, parsed)
        })
        .collect();
    writer.reparse_on_parser_change("claude-code", parser_version).expect("record the older parser version");
    writer.apply_index(&pending, &legacy, records.len() as u64).expect("index as the older parser did");
    assert!(
        writer.reader().pending_index_work().expect("read index work").is_empty(),
        "the legacy index is complete"
    );
    pending
}

fn type_of(record: &Value) -> String {
    let kind = record["type"].as_str().expect("records have a type");
    match record["attachment"]["type"].as_str() {
        Some(attachment) => format!("{kind}:{attachment}"),
        None => kind.into(),
    }
}

/// Codex parser 7 treated response usage as an unrecognized conversation event.
struct CodexV7(Box<dyn SourceParser>);

impl SourceParser for CodexV7 {
    fn parse_version(&self) -> u32 {
        7
    }

    fn parse(&self, record: &str) -> ParsedRecord {
        let mut parsed = self.0.parse(record);
        let value: Value = serde_json::from_str(record).expect("archived Codex records are JSON");
        if value["type"] == "event_msg" && value["payload"]["type"] == "raw_response_completed" {
            parsed.events = vec![Event::Unknown {
                record_type: "event_msg:raw_response_completed".into(),
                metadata: false,
            }];
        }
        parsed
    }
}

#[test]
fn codex_response_usage_warning_clears_from_the_archive_without_the_source() {
    let home = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let host = HostEnv { home: home.path().into(), vars: Default::default() };
    let folder = home.path().join(".codex/sessions/2026/12/12");
    std::fs::create_dir_all(&folder).unwrap();
    let path = folder.join("rollout-example.jsonl");
    let raw = include_str!(
        "../../../fixtures/codex/0.177.1/sessions/2026/12/12/rollout-2026-12-12T00-00-00-00000000-0000-4000-8000-000000000001.jsonl"
    );
    std::fs::write(&path, raw).unwrap();
    let codex = catch_registry::adapters(&host).into_iter().find(|a| a.id.as_str() == "codex").unwrap();
    let old = SourceAdapter { parser: Box::new(CodexV7(codex.parser)), ..codex };
    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), vec![old], host.clone());
    assert!(engine.sync().unwrap().failures.is_empty());
    assert_eq!(
        engine.reader().source_counts().unwrap()[0].unknown_records,
        [Counted { name: "event_msg:raw_response_completed".into(), count: 1 }]
    );
    drop(engine);
    std::fs::remove_file(path).unwrap();

    let adapters = catch_registry::adapters(&host);
    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), adapters, host);
    let report = engine.sync().unwrap();
    assert_eq!(report.files_read, 0);
    assert!(report.failures.is_empty());
    let counts = engine.reader().source_counts().unwrap();
    assert!(counts[0].unknown_records.is_empty(), "{:?}", counts[0].unknown_records);
    assert!(counts[0].unknown_metadata.is_empty());
    assert!(!engine.sync().unwrap().changed);
}

#[test]
fn recognizing_claude_metadata_clears_old_warnings_without_the_source() {
    let home = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let metadata = include_str!(
        "../../../fixtures/claude-code/2.1.330/projects/-Users-user-work-demo/history-metadata.jsonl"
    );
    let records: Vec<String> = metadata.lines().map(str::to_owned).collect();
    let pending = indexed_by_an_older_parser(data.path(), home.path(), &records, 1, |record| {
        Event::Unknown { record_type: type_of(record), metadata: false }
    });
    let counts = Writer::open(data.path()).unwrap().reader().source_counts().unwrap();
    assert_eq!(
        counts[0].unknown_records,
        [
            Counted { name: "file-history-delta".into(), count: 3 },
            Counted { name: "pr-link".into(), count: 1 }
        ]
    );

    let host = HostEnv { home: home.path().into(), vars: Default::default() };
    let adapters = catch_registry::adapters(&host);
    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), adapters, host);
    let report = engine.sync().unwrap();
    assert_eq!(report.files_read, 0);
    assert!(report.failures.is_empty());
    assert!(engine.reader().source_counts().unwrap()[0].unknown_records.is_empty());
    let archived = engine.reader().records(pending.file_id, pending.version, 0).unwrap();
    assert_eq!(archived.into_iter().map(|(_, line)| line).collect::<Vec<_>>(), records);
    assert!(engine.reader().pending_index_work().unwrap().is_empty());
    assert!(!engine.sync().unwrap().changed);
    drop(engine);
    data.close().unwrap();
    home.close().unwrap();
}

#[test]
fn unreviewed_metadata_moves_to_separate_diagnostics_on_upgrade_without_the_source() {
    let home = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    // Unknown types an earlier Catch counted alike: one off the message chain, one on it, and
    // attachments with and without the human origin Catch reads prompts from.
    let records = [
        r#"{"sessionId":"s1","type":"future-metadata"}"#.to_owned(),
        r#"{"parentUuid":null,"sessionId":"s1","type":"future-turn","uuid":"u1"}"#.to_owned(),
        r#"{"attachment":{"type":"future_reminder"},"parentUuid":"u1","sessionId":"s1","type":"attachment","uuid":"u2"}"#.to_owned(),
        r#"{"attachment":{"origin":{"kind":"human"},"type":"future_input"},"parentUuid":"u2","sessionId":"s1","type":"attachment","uuid":"u3"}"#.to_owned(),
    ];
    indexed_by_an_older_parser(data.path(), home.path(), &records, 1, |record| Event::Unknown {
        record_type: type_of(record),
        metadata: false,
    });
    let counts = Writer::open(data.path()).unwrap().reader().source_counts().unwrap();
    assert_eq!(counts[0].unknown_records.len(), 4);
    assert!(counts[0].unknown_metadata.is_empty());

    let host = HostEnv { home: home.path().into(), vars: Default::default() };
    let adapters = catch_registry::adapters(&host);
    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), adapters, host);
    assert!(engine.sync().unwrap().failures.is_empty());
    let counts = engine.reader().source_counts().unwrap();
    assert_eq!(
        counts[0].unknown_records,
        [
            Counted { name: "attachment:future_input".into(), count: 1 },
            Counted { name: "future-turn".into(), count: 1 }
        ]
    );
    assert_eq!(
        counts[0].unknown_metadata,
        [
            Counted { name: "attachment:future_reminder".into(), count: 1 },
            Counted { name: "future-metadata".into(), count: 1 }
        ]
    );
    drop(engine);
    data.close().unwrap();
    home.close().unwrap();
}

#[test]
fn reviewed_request_route_replays_from_parser_12_without_the_source() {
    let home = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let host = HostEnv { home: home.path().into(), vars: Default::default() };
    let adapters = catch_registry::adapters(&host);
    let source = adapters.iter().find(|source| source.id.as_str() == "claude-code").unwrap();
    let raw = include_str!("../../../fixtures/claude-code/2.1.337/projects/example-demo/request-route.jsonl")
        .trim();
    let directory = home.path().join(".claude/projects/demo");
    std::fs::create_dir_all(&directory).unwrap();
    let path = directory.join("history-metadata.jsonl");
    std::fs::write(&path, format!("{raw}\n")).unwrap();
    let file = source.reader.discover().files.remove(0);
    let records = source.reader.read(&file, None).unwrap().unwrap().records;
    std::fs::remove_file(path).unwrap();
    let pending = indexed_by_an_older_parser(data.path(), home.path(), &records, 12, |record| {
        Event::Unknown { record_type: type_of(record), metadata: true }
    });
    let counts = Writer::open(data.path()).unwrap().reader().source_counts().unwrap();
    assert_eq!(counts[0].unknown_metadata, [Counted { name: "api-request-route".into(), count: 1 }]);

    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), adapters, host);
    let report = engine.sync().unwrap();
    assert_eq!(report.files_read, 0);
    assert!(report.failures.is_empty());
    let counts = engine.reader().source_counts().unwrap();
    assert!(counts[0].unknown_metadata.is_empty());
    assert!(counts[0].unknown_records.is_empty());
    let archived = engine.reader().records(pending.file_id, pending.version, 0).unwrap();
    assert_eq!(archived.into_iter().map(|(_, line)| line).collect::<Vec<_>>(), records);
    assert!(engine.reader().pending_index_work().unwrap().is_empty());
    assert!(!engine.sync().unwrap().changed);
    drop(engine);
    data.close().unwrap();
    home.close().unwrap();
}

#[test]
fn reviewed_call_start_replays_from_parser_16_without_the_source() {
    let home = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let host = HostEnv { home: home.path().into(), vars: Default::default() };
    let adapters = catch_registry::adapters(&host);
    let source = adapters.iter().find(|source| source.id.as_str() == "claude-code").unwrap();
    let raw = include_str!("../../../fixtures/claude-code/2.1.358/projects/example-demo/call-started.jsonl");
    let directory = home.path().join(".claude/projects/demo");
    std::fs::create_dir_all(&directory).unwrap();
    let path = directory.join("history-metadata.jsonl");
    std::fs::write(&path, raw).unwrap();
    let file = source.reader.discover().files.remove(0);
    let records = source.reader.read(&file, None).unwrap().unwrap().records;
    std::fs::remove_file(path).unwrap();
    let pending = indexed_by_an_older_parser(data.path(), home.path(), &records, 16, |record| {
        Event::Unknown { record_type: type_of(record), metadata: true }
    });
    let counts = Writer::open(data.path()).unwrap().reader().source_counts().unwrap();
    assert_eq!(counts[0].unknown_metadata, [Counted { name: "call-started".into(), count: 1 }]);

    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), adapters, host);
    let report = engine.sync().unwrap();
    assert_eq!(report.files_read, 0);
    assert!(report.failures.is_empty());
    let counts = engine.reader().source_counts().unwrap();
    assert!(counts[0].unknown_metadata.is_empty());
    assert!(counts[0].unknown_records.is_empty());
    let archived = engine.reader().records(pending.file_id, pending.version, 0).unwrap();
    assert_eq!(archived.into_iter().map(|(_, line)| line).collect::<Vec<_>>(), records);
    assert!(engine.reader().pending_index_work().unwrap().is_empty());
    assert!(!engine.sync().unwrap().changed);
    drop(engine);
    data.close().unwrap();
    home.close().unwrap();
}
