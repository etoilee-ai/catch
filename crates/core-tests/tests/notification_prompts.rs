//! Parser upgrades remove automatic notifications from prompts even after source deletion.
use catch_domain::{Cursor, Event, FileRole, Fingerprint, HostEnv};
use catch_engine::{Engine, prompts};
use catch_store::{FileKey, Writer};
use serde_json::Value;

#[test]
fn upgrading_deleted_claude_sessions_removes_notification_prompts_and_repeated_groups() {
    let home = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let host = HostEnv { home: home.path().into(), vars: Default::default() };
    let adapters = catch_registry::adapters(&host);
    let source = adapters.iter().find(|source| source.id.as_str() == "claude-code").unwrap();
    let fixture = include_str!(
        "../../../fixtures/claude-code/2.1.330/projects/-Users-user-work-demo/notification-origins.jsonl"
    );
    // Three deliveries of each source notification exercise automatic common-prompt grouping.
    let records: Vec<String> =
        fixture.lines().flat_map(|record| std::iter::repeat_n(record.to_owned(), 3)).collect();
    let cursor = Cursor {
        offset: 1,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
        size: 1,
        modified: 0,
        compressed: false,
    };
    let path = home.path().join(".claude/projects/demo/notifications.jsonl");
    let key = FileKey { agent: "claude-code", path: &path.to_string_lossy() };
    assert!(!path.exists());
    let mut writer = Writer::open(data.path()).unwrap();
    writer.append(key, FileRole::Main, &cursor, &records, 8).unwrap();
    let pending = writer.reader().pending_index_work().unwrap().remove(0);
    let legacy: Vec<_> = records
        .iter()
        .enumerate()
        .map(|(seq, record)| {
            let mut parsed = source.parser.parse(record);
            let value: Value = serde_json::from_str(record).unwrap();
            if let Some(text) = value["message"]["content"].as_str()
                && value["origin"].is_null()
            {
                parsed.events = vec![Event::Prompt { text: text.into() }];
                parsed.input = Default::default();
            }
            (seq as u64, parsed)
        })
        .collect();
    writer.apply_index(&pending, &legacy, records.len() as u64).unwrap();
    writer.reparse_on_parser_change(key.agent, 6).unwrap();
    let before = prompts::my_prompts(writer.reader()).unwrap();
    assert_eq!(before.prompts.len(), 9);
    assert_eq!(before.common.len(), 3);
    drop(writer);

    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), adapters, host.clone());
    let report = engine.sync().unwrap();
    assert!(report.changed);
    assert_eq!(report.files_read, 0);
    assert!(report.failures.is_empty());
    let listed = prompts::my_prompts(engine.reader()).unwrap();
    assert_eq!(listed.prompts.len(), 3);
    assert!(
        listed.prompts.iter().all(|prompt| prompt.text == "Check the example project and run its tests.")
    );
    assert_eq!(listed.common.len(), 1);
    let session = engine.reader().session(key.agent, "example-notifications").unwrap().unwrap();
    assert_eq!(session.turn_count, 3);
    assert_eq!(session.first_prompt.as_deref(), Some("Check the example project and run its tests."));
    assert!(engine.reader().search("automatic notification", 10).unwrap().is_empty());
    assert!(!engine.reader().search("example project", 10).unwrap().is_empty());
    assert_eq!(engine.reader().file(key).unwrap().unwrap().cursor, cursor);
    assert!(engine.reader().pending_index_work().unwrap().is_empty());
    assert!(!engine.sync().unwrap().changed);
    drop(engine);

    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), catch_registry::adapters(&host), host);
    assert!(!engine.sync().unwrap().changed);
    assert_eq!(prompts::my_prompts(engine.reader()).unwrap(), listed);
    drop(engine);
    data.close().unwrap();
    home.close().unwrap();
}
