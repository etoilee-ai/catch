//! Constructed upgrade/replay cases. Never read or modify a real agent home.
use std::fs;

use catch_domain::{FileRole, HostEnv};
use catch_engine::Engine;
use catch_store::{FileKey, Writer};
use serde_json::{Value, json};

fn queued(uuid: &str, identity: &str) -> String {
    json!({"type":"attachment", "uuid":uuid, "sessionId":"structure", "cwd":"/demo",
        "timestamp":"2026-11-25T00:00:00Z", "parentUuid":null,
        "attachment":{"type":"queued_command", "origin":{"kind":"human"},
            "source_uuid":identity, "delivery_id":identity, "prompt":"same words"}})
    .to_string()
}

#[test]
fn source_refresh_recovers_structure_then_deleted_source_replays_without_guessing() {
    for (relative, role) in
        [("session.jsonl", FileRole::Main), ("session/subagents/agent-child.jsonl", FileRole::Sidechain)]
    {
        let home = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        let host = HostEnv { home: home.path().into(), vars: Default::default() };
        let path = home.path().join(".claude/projects/demo").join(relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let raw = [
            queued("one", "first-input"),
            queued("two", "second-input"),
            queued("redelivery", "first-input"),
        ];
        fs::write(&path, raw.join("\n") + "\n").unwrap();
        let adapters = catch_registry::adapters(&host);
        let source = adapters.iter().find(|a| a.id.as_str() == "claude-code").unwrap();
        let strip_version = source.reader.strip_version();
        // The refresh threshold re-reads both main and sidechain sources.
        assert!(source.reader.needs_archive_refresh(6, role));
        assert!(source.reader.needs_archive_refresh(10, role));
        assert!(!source.reader.needs_archive_refresh(11, role));
        let file = source.reader.discover().files.into_iter().find(|f| f.path == path).unwrap();
        let batch = source.reader.read(&file, None).unwrap().unwrap();
        let legacy: Vec<_> = batch
            .records
            .iter()
            .map(|line| {
                let mut record: Value = serde_json::from_str(line).unwrap();
                let attachment = record["attachment"].as_object_mut().unwrap();
                attachment.remove("source_uuid");
                attachment.remove("delivery_id");
                record.to_string()
            })
            .collect();
        // Archive keys use the adapter's spelling, including native Windows separators.
        let path_text = file.path.to_string_lossy();
        let key = FileKey { agent: "claude-code", path: &path_text };
        let gone_path = home.path().join(".claude/projects/demo/gone.jsonl");
        let gone_text = gone_path.to_string_lossy();
        let gone = FileKey { agent: "claude-code", path: &gone_text };
        let mut writer = Writer::open(data.path()).unwrap();
        writer.append(key, role, &batch.cursor, &legacy, 6).unwrap();
        writer.append(gone, FileRole::Main, &batch.cursor, &legacy, 6).unwrap();
        drop(writer);
        let mut engine = Engine::new(Writer::open(data.path()).unwrap(), adapters, host.clone());
        let report = engine.sync().unwrap();
        assert_eq!(report.files_rewritten, 1);
        assert!(report.failures.is_empty());
        assert_eq!(fs::read_to_string(&path).unwrap(), raw.join("\n") + "\n");
        let state = engine.reader().file(key).unwrap().unwrap();
        assert_eq!(state.strip_version, strip_version);
        let archived = engine.reader().records(state.id, state.version, 0).unwrap();
        assert_eq!(archived.iter().map(|(_, line)| line.clone()).collect::<Vec<_>>(), batch.records);
        let old_state = engine.reader().file(gone).unwrap().unwrap();
        assert_eq!(old_state.strip_version, 6);
        assert_eq!(
            engine
                .reader()
                .records(old_state.id, old_state.version, 0)
                .unwrap()
                .iter()
                .map(|(_, line)| line.clone())
                .collect::<Vec<_>>(),
            legacy
        );
        assert!(!engine.sync().unwrap().changed);
        drop(engine);
        fs::remove_file(&path).unwrap();
        // Force parser-version replay through the normal engine path, with both sources absent.
        let mut writer = Writer::open(data.path()).unwrap();
        writer.reparse_on_parser_change("claude-code", 1).unwrap();
        drop(writer);
        let mut engine =
            Engine::new(Writer::open(data.path()).unwrap(), catch_registry::adapters(&host), host);
        let replay = engine.sync().unwrap();
        assert_eq!(replay.files_read, 0);
        assert!(replay.failures.is_empty());
        assert_eq!(engine.reader().records(state.id, state.version, 0).unwrap(), archived);
        let session = engine.reader().session("claude-code", "structure").unwrap().unwrap();
        assert_eq!(session.first_prompt.as_deref(), Some("same words"));
        // Stage 1 retains historical record counts, including redelivery and the legacy file.
        assert_eq!(session.turn_count, if role == FileRole::Main { 6 } else { 3 });
        assert!(!engine.sync().unwrap().changed);
        drop(engine);
        data.close().unwrap();
        home.close().unwrap();
    }
}
