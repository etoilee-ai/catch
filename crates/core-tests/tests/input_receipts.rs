//! Constructed native-format records exercise receipt attribution through normal engine replay.
use catch_domain::{FileRole, HostEnv, InputDelivery, InputOrigin, InputReceipt};
use catch_engine::{Engine, prompts};
use catch_store::{FileKey, Writer};
use serde_json::json;

#[test]
fn native_ids_admit_identical_words_by_origin_and_rebuild_without_source_files() {
    for agent in ["claude-code", "codex"] {
        let home = tempfile::tempdir().unwrap();
        let profile = tempfile::tempdir().unwrap();
        let host = HostEnv { home: home.path().into(), vars: Default::default() };
        let adapters = catch_registry::adapters(&host);
        let source = adapters.iter().find(|a| a.id.as_str() == agent).unwrap();
        let cwd = home.path().join("project").to_string_lossy().into_owned();
        let mut records = Vec::new();
        if agent == "codex" {
            records.push(
                json!({"type":"session_meta","payload":{"id":"s","cwd":cwd,"source":"cli"}}).to_string(),
            );
        }
        for (index, text) in
            ["MACHINE_SENTINEL", "Same ordinary words", "Same ordinary words"].iter().enumerate()
        {
            let raw = if agent == "claude-code" {
                json!({"type":"user","sessionId":"s","cwd":cwd,"uuid":format!("native-{index}"),"message":{"role":"user","content":text}})
            } else {
                json!({"type":"event_msg","payload":{"type":"user_message","client_id":format!("native-{index}"),"message":text}})
            };
            records.push(raw.to_string());
        }
        let path = home.path().join("missing-native-session.jsonl");
        std::fs::write(&path, records.join("\n") + "\n").unwrap();
        let batch = source
            .reader
            .read(
                &catch_source::DiscoveredFile {
                    path: path.clone(),
                    role: FileRole::Main,
                    modified: None,
                    size: None,
                    archived: false,
                },
                None,
            )
            .unwrap()
            .unwrap();
        std::fs::remove_file(&path).unwrap();
        let key_path = path.to_string_lossy();
        let mut writer = Writer::open(profile.path()).unwrap();
        writer
            .append(
                FileKey { agent, path: &key_path },
                FileRole::Main,
                &batch.cursor,
                &batch.records,
                source.reader.strip_version(),
            )
            .unwrap();
        drop(writer);
        let mut engine = Engine::new(Writer::open(profile.path()).unwrap(), adapters, host.clone());
        engine.sync().unwrap();
        assert_eq!(prompts::my_prompts(engine.reader()).unwrap().prompts.len(), 3);
        drop(engine);
        let mut writer = Writer::open(profile.path()).unwrap();
        let older_cwd = home.path().join("older-project").to_string_lossy().into_owned();
        for index in 0..3 {
            writer
                .record_input_receipt(&InputReceipt {
                    submission_id: format!("host-{index}"),
                    agent: agent.into(),
                    session_id: "s".into(),
                    cwd: older_cwd.clone(),
                    origin: if index == 2 { InputOrigin::Interactive } else { InputOrigin::Automated },
                    delivery: InputDelivery::Inserted,
                    source_input_id: Some(format!("native-{index}")),
                })
                .unwrap();
        }
        drop(writer);
        let mut engine =
            Engine::new(Writer::open(profile.path()).unwrap(), catch_registry::adapters(&host), host.clone());
        engine.sync().unwrap();
        check(&engine, agent);
        assert!(!engine.sync().unwrap().changed);
        drop(engine);
        let mut writer = Writer::open(profile.path()).unwrap();
        writer
            .record_input_receipt(&InputReceipt {
                submission_id: "never-imported".into(),
                agent: agent.into(),
                session_id: "receipt-only".into(),
                cwd: older_cwd.clone(),
                origin: InputOrigin::Automated,
                delivery: InputDelivery::Unconfirmed,
                source_input_id: None,
            })
            .unwrap();
        writer.exclude_dir(&older_cwd, 0).unwrap();
        drop(writer);
        std::fs::remove_file(profile.path().join("index.db")).unwrap();
        let mut engine =
            Engine::new(Writer::open(profile.path()).unwrap(), catch_registry::adapters(&host), host);
        let replay = engine.sync().unwrap();
        assert_eq!(replay.files_read, 0);
        assert!(replay.failures.is_empty());
        assert!(engine.reader().input_receipt("never-imported").unwrap().is_none());
        for index in 0..3 {
            assert!(engine.reader().input_receipt(&format!("host-{index}")).unwrap().is_some());
        }
        check(&engine, agent);
        assert!(!engine.sync().unwrap().changed);
        drop(engine);
        profile.close().unwrap();
        home.close().unwrap();
    }
}

fn check(engine: &Engine, agent: &str) {
    let listed = prompts::my_prompts(engine.reader()).expect("read admitted prompts");
    assert_eq!(listed.prompts.len(), 1);
    assert_eq!(listed.prompts[0].text, "Same ordinary words");
    assert!(listed.common.is_empty());
    assert!(engine.reader().search("MACHINE_SENTINEL", 10).expect("search excluded automation").is_empty());
    assert_eq!(engine.reader().search("ordinary", 10).expect("search admitted user words").len(), 1);
    let session = engine.reader().session(agent, "s").expect("read session").expect("indexed session");
    assert_eq!(session.first_prompt.as_deref(), Some("Same ordinary words"));
    assert_eq!(session.turn_count, 1);
}
