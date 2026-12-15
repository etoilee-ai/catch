//! Local control invocations remain readable after an upgrade replays a deleted source.
use catch_domain::{ChatKind, Cursor, Event, FileRole, Fingerprint, HostEnv};
use catch_engine::{Engine, history, prompts};
use catch_store::{FileKey, Writer};

#[test]
fn upgrading_local_commands_repairs_prompts_search_and_turns_without_deleting_history() {
    let home = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let host = HostEnv { home: home.path().into(), vars: Default::default() };
    let adapters = catch_registry::adapters(&host);
    let source = adapters.iter().find(|source| source.id.as_str() == "claude-code").unwrap();
    let records: Vec<_> = include_str!(
        "../../../fixtures/claude-code/2.1.325/projects/example-local-commands/local-commands.jsonl"
    )
    .lines()
    .map(str::to_owned)
    .collect();
    let path = home.path().join(".claude/projects/demo/local-commands.jsonl");
    let key = FileKey { agent: "claude-code", path: &path.to_string_lossy() };
    let cursor = Cursor {
        offset: 1,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
        size: 1,
        modified: 0,
        compressed: false,
    };
    let mut writer = Writer::open(data.path()).unwrap();
    writer.append(key, FileRole::Main, &cursor, &records, 9).unwrap();
    let pending = writer.reader().pending_index_work().unwrap().remove(0);
    let mut legacy: Vec<_> =
        records.iter().enumerate().map(|(seq, record)| (seq as u64, source.parser.parse(record))).collect();
    legacy[1].1.events = vec![Event::Prompt { text: "/usage".into() }];
    writer.apply_index(&pending, &legacy, records.len() as u64).unwrap();
    writer.reparse_on_parser_change(key.agent, 7).unwrap();
    assert_eq!(prompts::my_prompts(writer.reader()).unwrap().prompts.len(), 1);
    assert_eq!(writer.reader().session(key.agent, "example-local-session").unwrap().unwrap().turn_count, 1);
    assert!(!writer.reader().search("usage", 10).unwrap().is_empty());
    drop(writer);

    assert!(!path.exists());
    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), adapters, host.clone());
    let report = engine.sync().unwrap();
    assert_eq!(report.files_read, 0);
    assert!(report.failures.is_empty());
    assert!(prompts::my_prompts(engine.reader()).unwrap().prompts.is_empty());
    assert!(engine.reader().search("usage", 10).unwrap().is_empty());
    let session = engine.reader().session(key.agent, "example-local-session").unwrap().unwrap();
    assert_eq!(session.turn_count, 0);
    assert_eq!(session.first_prompt, None);
    let read = |engine: &Engine| {
        history::read(&catch_registry::adapters(&host), engine.reader(), key.agent, "example-local-session")
            .unwrap()
    };
    let archived = read(&engine);
    assert!(!archived.source_available);
    assert_eq!(archived.entries.len(), 1);
    assert_eq!(archived.entries[0].kind, ChatKind::Notice);
    assert_eq!(archived.entries[0].text, "/usage");
    assert_eq!(engine.reader().file(key).unwrap().unwrap().cursor, cursor);
    assert!(!engine.sync().unwrap().changed);
    drop(engine);

    let mut engine =
        Engine::new(Writer::open(data.path()).unwrap(), catch_registry::adapters(&host), host.clone());
    assert!(!engine.sync().unwrap().changed);
    assert!(prompts::my_prompts(engine.reader()).unwrap().prompts.is_empty());
    assert_eq!(
        serde_json::to_value(read(&engine).entries).unwrap(),
        serde_json::to_value(archived.entries).unwrap()
    );
    drop(engine);
    data.close().unwrap();
    home.close().unwrap();
}

#[test]
fn compaction_control_replay_keeps_authored_instructions_and_history() {
    let fixtures = [
        (
            include_str!("../../../fixtures/claude-code/2.1.325/projects/example-controls/compact.jsonl"),
            "/compact",
        ),
        (
            include_str!("../../../fixtures/claude-code/2.1.335/projects/example-controls/autocompact.jsonl"),
            "/autocompact auto all",
        ),
    ];
    for (fixture, control) in fixtures {
        let home = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        let host = HostEnv { home: home.path().into(), vars: Default::default() };
        let adapters = catch_registry::adapters(&host);
        let source = adapters.iter().find(|source| source.id.as_str() == "claude-code").unwrap();
        let raw = fixture.trim().to_owned();
        let mut authored: serde_json::Value = serde_json::from_str(&raw).unwrap();
        authored["uuid"] = "authored-compaction".into();
        authored["message"]["content"] = "<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args>keep the requirements</command-args>".into();
        let mut records: Vec<String> = (0..3)
            .map(|index| {
                let mut record: serde_json::Value = serde_json::from_str(&raw).unwrap();
                record["uuid"] = format!("local-control-{index}").into();
                record["turnAttributionKey"] = record["uuid"].clone();
                record.to_string()
            })
            .collect();
        records.push(authored.to_string());
        let session_id = authored["sessionId"].as_str().unwrap();
        let cursor = Cursor {
            offset: 1,
            fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
            size: 1,
            modified: 0,
            compressed: false,
        };
        let path = home.path().join(".claude/projects/demo/compaction.jsonl");
        let key = FileKey { agent: "claude-code", path: &path.to_string_lossy() };
        let mut writer = Writer::open(data.path()).unwrap();
        writer.append(key, FileRole::Main, &cursor, &records, source.reader.strip_version()).unwrap();
        let work = writer.reader().pending_index_work().unwrap().remove(0);
        let legacy: Vec<_> = records
            .iter()
            .enumerate()
            .map(|(seq, record)| {
                let mut parsed = source.parser.parse(record);
                if seq < 3 {
                    parsed.events = vec![Event::Prompt { text: control.into() }];
                }
                (seq as u64, parsed)
            })
            .collect();
        writer.apply_index(&work, &legacy, records.len() as u64).unwrap();
        writer.reparse_on_parser_change(key.agent, 13).unwrap();
        let before = prompts::my_prompts(writer.reader()).unwrap();
        assert_eq!(before.prompts.len(), 4);
        assert!(before.common.is_empty());
        drop(writer);
        assert!(!path.exists(), "the repair must work from archived records alone");

        let mut engine = Engine::new(Writer::open(data.path()).unwrap(), adapters, host.clone());
        assert_eq!(engine.sync().unwrap().files_read, 0);
        let after = prompts::my_prompts(engine.reader()).unwrap();
        assert_eq!(after.prompts.len(), 1, "{control}");
        assert_eq!(after.prompts[0].text, "/compact keep the requirements");
        assert!(after.common.is_empty());
        assert!(engine.reader().search("autocompact", 10).unwrap().is_empty());
        assert_eq!(engine.reader().search("compact", 10).unwrap().len(), 1);
        let session = engine.reader().session(key.agent, session_id).unwrap().unwrap();
        assert_eq!(session.turn_count, 1);
        assert_eq!(session.first_prompt.as_deref(), Some("/compact keep the requirements"));
        let read = |engine: &Engine| {
            history::read(&catch_registry::adapters(&host), engine.reader(), key.agent, session_id).unwrap()
        };
        let history = read(&engine);
        assert_eq!(history.entries.len(), 4);
        for entry in &history.entries[..3] {
            assert_eq!(entry.kind, ChatKind::Notice);
            assert_eq!(entry.text, control);
        }
        assert_eq!(history.entries[3].kind, ChatKind::User);
        assert_eq!(history.entries[3].text, "/compact keep the requirements");
        assert!(!history.source_available);
        assert_eq!(engine.reader().file(key).unwrap().unwrap().cursor, cursor);
        assert!(!engine.sync().unwrap().changed);
        drop(engine);
        let mut engine =
            Engine::new(Writer::open(data.path()).unwrap(), catch_registry::adapters(&host), host.clone());
        assert!(!engine.sync().unwrap().changed);
        assert_eq!(prompts::my_prompts(engine.reader()).unwrap(), after);
        assert_eq!(
            serde_json::to_value(read(&engine).entries).unwrap(),
            serde_json::to_value(history.entries).unwrap()
        );
        drop(engine);
        data.close().unwrap();
        home.close().unwrap();
    }
}
