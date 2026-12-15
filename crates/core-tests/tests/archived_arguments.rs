//! Constructed source-to-archive history cases for calls without a matching result.
use catch_domain::{ChatKind, HostEnv};
use catch_engine::{Engine, history};
use catch_store::Writer;
use serde_json::json;

#[test]
fn encoded_arguments_keep_live_literals_but_never_expose_archived_markers() {
    let home = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let host = HostEnv { home: home.path().into(), vars: Default::default() };
    let path = home.path().join(".codex/sessions/2026/11/26/rollout-arguments.jsonl");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let cases = [
        ("empty", json!({"chars":""}), 0),
        ("input", json!({"chars":"你好"}), 6),
        ("plan", json!({"plan":[{"step":"private plan","done":false}]}), 12),
        ("literal", json!({"chars":"{\"$stripped\":{\"len\":123,\"xxh3\":\"0123456789abcdef\"}}"}), 51),
        ("shape", json!({"note":{"$stripped":{"len":999999,"xxh3":"0123456789abcdef"}}}), 16),
        ("cut-shape", json!({"note":{"$cut":{"len":999999,"xxh3":"0123456789abcdef","head":"fake"}}}), 20),
        ("command", json!({"cmd":"echo retained"}), 0),
    ];
    let mut records = vec![
        json!({"type":"session_meta","payload":{"id":"arguments","cwd":"/demo"}}),
        json!({"type":"event_msg","payload":{"type":"user_message","message":"inspect tools"}}),
    ];
    for (id, arguments, _) in &cases {
        records.push(json!({"type":"response_item","payload":{"type":"function_call",
            "call_id":id,"name":id,"arguments":arguments.to_string()}}));
    }
    std::fs::write(&path, records.iter().map(|r| r.to_string() + "\n").collect::<String>()).unwrap();
    let adapters = catch_registry::adapters(&host);
    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), catch_registry::adapters(&host), host);
    assert!(engine.sync().unwrap().failures.is_empty());
    let live = history::read(&adapters, engine.reader(), "codex", "arguments").unwrap();
    for (id, arguments, _) in &cases {
        let row = live.entries.iter().find(|row| row.title == *id).unwrap();
        assert_eq!(row.kind, ChatKind::Tool);
        assert_eq!(row.unavailable_bytes, 0);
        assert_eq!(row.text, arguments.to_string());
        assert_eq!(
            history::detail(&adapters, engine.reader(), "codex", "arguments", &row.id).unwrap().raw,
            arguments.to_string()
        );
    }
    std::fs::remove_file(&path).unwrap();
    let archived = history::read(&adapters, engine.reader(), "codex", "arguments").unwrap();
    assert!(!archived.source_available);
    for (id, arguments, bytes) in &cases {
        let row = archived.entries.iter().find(|row| row.title == *id).unwrap();
        assert_eq!(row.unavailable_bytes, *bytes, "{id}");
        assert_eq!(row.detail_bytes, 0, "{id}");
        if *id == "command" {
            assert_eq!(row.text, arguments.to_string());
        } else {
            assert!(row.text.is_empty(), "{id}: {}", row.text);
        }
    }
}
