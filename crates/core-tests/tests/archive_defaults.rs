//! Constructed version-upgrade cases, with no access to a real agent home.
use std::fs;

use catch_domain::{FileRole, HostEnv};
use catch_engine::Engine;
use catch_store::{FileKey, Writer};
use serde_json::{Value, json};

#[test]
fn codex_structure_refreshes_once_and_deleted_sources_keep_their_evidence() {
    for sidechain in [false, true] {
        let home = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        let host = HostEnv { home: home.path().into(), vars: Default::default() };
        let path = home.path().join(".codex/sessions/2026/11/26/rollout-structure.jsonl");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut meta = json!({"id":"structure", "cwd":"/demo", "source":"cli"});
        if sidechain {
            meta["id"] = json!("child");
            meta["thread_source"] = json!("subagent");
            meta["parent_thread_id"] = json!("structure");
        }
        let raw = [
            json!({"type":"session_meta","payload":meta}),
            json!({"type":"event_msg","metadata":{"history_sequence":2,"note":"private metadata"},
                "payload":{"type":"user_message","message":"same words"}}),
            json!({"type":"compacted","payload":{"message":"private summary",
                "replacement_history":[{"type":"message","role":"user",
                    "content":[{"type":"input_text","text":"private model context"}]}]}}),
        ];
        let content = raw.iter().map(Value::to_string).collect::<Vec<_>>().join("\n") + "\n";
        fs::write(&path, &content).unwrap();
        let adapters = catch_registry::adapters(&host);
        let adapter = adapters.iter().find(|a| a.id.as_str() == "codex").unwrap();
        let role = if sidechain { FileRole::Sidechain } else { FileRole::Main };
        let strip_version = adapter.reader.strip_version();
        assert!(adapter.reader.needs_archive_refresh(2, role));
        assert!(adapter.reader.needs_archive_refresh(4, role));
        assert!(!adapter.reader.needs_archive_refresh(5, role));
        let file = adapter.reader.discover().files.into_iter().find(|f| f.path == path).unwrap();
        assert_eq!(file.role, role);
        let batch = adapter.reader.read(&file, None).unwrap().unwrap();
        let legacy: Vec<_> = batch
            .records
            .iter()
            .map(|line| {
                let mut value: Value = serde_json::from_str(line).unwrap();
                value.as_object_mut().unwrap().remove("metadata");
                if value["type"] == "compacted" {
                    value["payload"]["replacement_history"] =
                        catch_source::stripped(&value["payload"]["replacement_history"]);
                }
                value.to_string()
            })
            .collect();
        // Archive keys use the adapter's spelling, including native Windows separators.
        let path_text = file.path.to_string_lossy();
        let key = FileKey { agent: "codex", path: &path_text };
        let gone_path = path.with_file_name("rollout-gone.jsonl");
        let gone_text = gone_path.to_string_lossy();
        let gone = FileKey { agent: "codex", path: &gone_text };
        let mut writer = Writer::open(data.path()).unwrap();
        writer.append(key, role, &batch.cursor, &legacy, 2).unwrap();
        writer.append(gone, role, &batch.cursor, &legacy, 2).unwrap();
        drop(writer);
        let mut engine = Engine::new(Writer::open(data.path()).unwrap(), adapters, host.clone());
        let refreshed = engine.sync().unwrap();
        assert_eq!(refreshed.files_rewritten, 1);
        assert!(refreshed.failures.is_empty());
        assert_eq!(fs::read_to_string(&path).unwrap(), content);
        let state = engine.reader().file(key).unwrap().unwrap();
        assert_eq!(state.strip_version, strip_version);
        let archived = engine.reader().records(state.id, state.version, 0).unwrap();
        assert_eq!(archived.iter().map(|(_, line)| line.clone()).collect::<Vec<_>>(), batch.records);
        assert!(!archived.iter().any(|(_, line)| line.contains("private")));
        let old = engine.reader().file(gone).unwrap().unwrap();
        assert_eq!(old.strip_version, 2);
        assert_eq!(
            engine
                .reader()
                .records(old.id, old.version, 0)
                .unwrap()
                .into_iter()
                .map(|(_, line)| line)
                .collect::<Vec<_>>(),
            legacy
        );
        assert!(!engine.sync().unwrap().changed);
        drop(engine);
        fs::remove_file(&path).unwrap();
        let mut writer = Writer::open(data.path()).unwrap();
        writer.reparse_on_parser_change("codex", 1).unwrap();
        drop(writer);
        let mut engine =
            Engine::new(Writer::open(data.path()).unwrap(), catch_registry::adapters(&host), host);
        let replay = engine.sync().unwrap();
        assert_eq!(replay.files_read, 0);
        assert!(replay.failures.is_empty());
        assert_eq!(engine.reader().records(state.id, state.version, 0).unwrap(), archived);
        if !sidechain {
            let session = engine.reader().session("codex", "structure").unwrap().unwrap();
            assert_eq!(session.first_prompt.as_deref(), Some("same words"));
            assert_eq!(session.turn_count, 2);
        }
        assert!(!engine.sync().unwrap().changed);
        drop(engine);
        data.close().unwrap();
        home.close().unwrap();
    }
}
