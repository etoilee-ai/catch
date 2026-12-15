use catch_domain::{ChatKind, HostEnv};
use catch_engine::{Engine, history};
use catch_store::Writer;
use serde_json::{Value, json};

#[test]
fn a_finished_edit_stays_finished_after_claude_records_its_api_request_copy() {
    let home = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let host = HostEnv { home: home.path().into(), vars: Default::default() };
    let path = home.path().join(".claude/projects/demo/session.jsonl");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let edit = json!({"type":"tool_use", "id":"toolu_edit", "name":"Edit", "input":{
        "file_path":"/work/replay-note.txt", "old_string":"a", "new_string":"b"
    }});
    let lines = [
        json!({"type":"user", "sessionId":"s", "message":{"content":"Append the marker"}}),
        json!({"type":"assistant", "sessionId":"s", "message":{"content":[edit.clone()]}}),
        json!({"type":"user", "sessionId":"s", "message":{"content":[{
            "type":"tool_result", "tool_use_id":"toolu_edit", "content":"The file has been updated."
        }]}}),
        json!({"type":"api-request-blob", "sessionId":"s", "message":{"role":"assistant", "content":[edit]}}),
    ];
    let raw = lines.iter().map(Value::to_string).collect::<Vec<_>>().join("\n") + "\n";
    std::fs::write(&path, raw).unwrap();
    let adapters = catch_registry::adapters(&host);
    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), catch_registry::adapters(&host), host);
    assert!(engine.sync().unwrap().failures.is_empty());
    let source = history::read(&adapters, engine.reader(), "claude-code", "s").unwrap();
    let tools: Vec<_> = source.entries.iter().filter(|entry| entry.kind == ChatKind::Tool).collect();
    assert_eq!(tools.len(), 1);
    assert_eq!(tools[0].status, "completed");
    assert_eq!(tools[0].paths, ["/work/replay-note.txt"]);
}
