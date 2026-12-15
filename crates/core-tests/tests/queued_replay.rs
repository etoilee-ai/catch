use catch_domain::{Cursor, Event, FileRole, Fingerprint, HostEnv};
use catch_engine::Engine;
use catch_store::{FileKey, Writer};
use serde_json::json;

#[test]
fn upgrading_a_deleted_source_recovers_queued_words_and_redacts_old_image_bytes_once() {
    let home = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let host = HostEnv { home: home.path().into(), vars: Default::default() };
    let adapters = catch_registry::adapters(&host);
    let raw = json!({"type":"attachment", "sessionId":"queued", "timestamp":"2026-11-25T00:00:00Z",
    "attachment":{"type":"queued_command", "origin":{"kind":"human"}, "prompt":[
        {"type":"text", "text":"追加检查"},
        {"type":"image", "source":{"data":"old-image-bytes"}}
    ]}})
    .to_string();
    let cursor = Cursor {
        offset: 42,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
        size: 42,
        modified: 0,
        compressed: false,
    };
    let path = home.path().join(".claude/projects/demo/queued.jsonl");
    let key = FileKey { agent: "claude-code", path: &path.to_string_lossy() };
    let mut writer = Writer::open(data.path()).unwrap();
    writer.append(key, FileRole::Main, &cursor, &[raw], 4).unwrap();
    let pending = writer.reader().pending_index_work().unwrap().remove(0);
    let old = catch_domain::ParsedRecord { session_id: Some("queued".into()), ..Default::default() };
    writer.apply_index(&pending, &[(0, old)], 1).unwrap();
    writer.reparse_on_parser_change(key.agent, 2).unwrap();
    drop(writer);

    assert!(!path.exists());
    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), adapters, host);
    let report = engine.sync().unwrap();
    assert!(report.changed);
    assert_eq!(report.files_read, 0);
    assert!(report.failures.is_empty());
    let archived = engine.reader().records(pending.file_id, pending.version, 0).unwrap();
    assert_eq!(archived.len(), 1);
    assert!(!archived[0].1.contains("old-image-bytes"));
    assert_eq!(source_facts(&archived[0].1), [Event::Prompt { text: "追加检查".into() }]);
    assert_eq!(engine.reader().file(key).unwrap().unwrap().cursor, cursor);
    let session = engine.reader().session(key.agent, "queued").unwrap().unwrap();
    assert_eq!(session.first_prompt.as_deref(), Some("追加检查"));
    assert_eq!(session.turn_count, 1);
    assert!(!engine.sync().unwrap().changed);
    assert_eq!(engine.reader().records(pending.file_id, pending.version, 0).unwrap(), archived);
    drop(engine);
    data.close().unwrap();
    home.close().unwrap();
}

fn source_facts(record: &str) -> Vec<Event> {
    let host = HostEnv::default();
    catch_registry::adapters(&host)
        .into_iter()
        .find(|source| source.id.as_str() == "claude-code")
        .expect("the registry includes the Claude Code adapter")
        .parser
        .parse(record)
        .events
}
