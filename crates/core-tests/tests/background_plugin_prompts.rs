//! Parser upgrades remove generated helper input without requiring its original session files.
use catch_domain::{Cursor, Event, FileRole, Fingerprint, HostEnv};
use catch_engine::{Engine, prompts};
use catch_store::{FileKey, Writer};
use serde_json::Value;

const HELPERS: [&str; 5] = [
    include_str!("../../../fixtures/claude-code/2.1.332/projects/observer-helpers/helper-1.jsonl"),
    include_str!("../../../fixtures/claude-code/2.1.332/projects/observer-helpers/helper-2.jsonl"),
    include_str!("../../../fixtures/claude-code/2.1.332/projects/observer-helpers/helper-3.jsonl"),
    include_str!("../../../fixtures/claude-code/2.1.332/projects/observer-helpers/helper-4.jsonl"),
    include_str!("../../../fixtures/claude-code/2.1.332/projects/observer-helpers/helper-5.jsonl"),
];

#[test]
fn deleted_plugin_sessions_replay_out_of_prompts_search_titles_and_common_groups() {
    let home = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let host = HostEnv { home: home.path().into(), vars: Default::default() };
    let adapters = catch_registry::adapters(&host);
    let adapter = adapters.iter().find(|adapter| adapter.id.as_str() == "claude-code").unwrap();
    let mut writer = Writer::open(data.path()).unwrap();
    let cursor = Cursor {
        offset: 1,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
        size: 1,
        modified: 0,
        compressed: false,
    };
    let mut archived = Vec::new();
    for (index, raw) in HELPERS.iter().enumerate() {
        let path = home.path().join(format!(".claude/projects/observer-helpers/helper-{index}.jsonl"));
        assert!(!path.exists());
        let record = raw.trim().to_owned();
        let mut parsed = adapter.parser.parse(&record);
        let value: Value = serde_json::from_str(&record).unwrap();
        // Seed exactly the user-role interpretation written by parser version 8.
        let text = value["message"]["content"][0]["text"].as_str().unwrap().to_owned();
        parsed.events = vec![Event::Prompt { text }];
        let session = parsed.session_id.clone().unwrap();
        writer
            .append(
                FileKey { agent: "claude-code", path: &path.to_string_lossy() },
                FileRole::Main,
                &cursor,
                std::slice::from_ref(&record),
                9,
            )
            .unwrap();
        let work = writer.reader().pending_index_work().unwrap().remove(0);
        writer.apply_index(&work, &[(0, parsed)], 1).unwrap();
        archived.push((work.file_id, work.version, session, record));
    }
    writer.reparse_on_parser_change("claude-code", 8).unwrap();
    let before = prompts::my_prompts(writer.reader()).unwrap();
    assert_eq!(before.prompts.len(), 5);
    assert_eq!(before.common.len(), 1);
    assert!(!writer.reader().search("observation", 10).unwrap().is_empty());
    drop(writer);

    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), adapters, host.clone());
    let report = engine.sync().unwrap();
    assert!(report.changed);
    assert_eq!(report.files_read, 0);
    assert!(report.failures.is_empty());
    assert_clean(&engine);
    for (id, version, session, record) in &archived {
        let session = engine.reader().session("claude-code", session).unwrap().unwrap();
        assert_eq!(session.turn_count, 0);
        assert_eq!(session.first_prompt, None);
        // A parser upgrade repairs derived data; existing archives retain their recorded evidence.
        assert_eq!(engine.reader().records(*id, *version, 0).unwrap(), [(0, record.clone())]);
    }
    assert!(!engine.sync().unwrap().changed);
    drop(engine);

    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), catch_registry::adapters(&host), host);
    assert!(!engine.sync().unwrap().changed);
    assert_clean(&engine);
    drop(engine);
    data.close().unwrap();
    home.close().unwrap();
}

fn assert_clean(engine: &Engine) {
    let listed = prompts::my_prompts(engine.reader()).expect("read prompts after replay");
    assert!(listed.prompts.is_empty());
    assert!(listed.common.is_empty());
    assert!(engine.reader().search("observation", 10).expect("read search after replay").is_empty());
    assert!(engine.reader().pending_index_work().expect("read pending replay work").is_empty());
}
