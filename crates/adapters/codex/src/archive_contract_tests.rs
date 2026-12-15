//! Constructed coverage; no claim that the official reader accepts reduced rollouts.
use catch_source::archive_contract::assert_archive_structure;
use serde_json::{Value, json};

fn check(raw: &Value) {
    let archived: Value = serde_json::from_str(&super::archive_record(&raw.to_string())).unwrap();
    assert_archive_structure(raw, &archived);
    assert!(!archived.to_string().contains("private-token"), "{archived}");
    assert_eq!(crate::parse_record(&raw.to_string()), crate::parse_record(&archived.to_string()));
}

#[test]
fn every_reviewed_kind_uses_the_same_structure_and_privacy_default() {
    let body = json!({"id":"private-token", "text":"private-token",
        "items":[{"type":"private-token","n":2,"enabled":true}], "empty":null});
    for kind in [
        "session_meta",
        "turn_context",
        "compacted",
        "world_state",
        "token_usage_record",
        "inter_agent_communication_metadata",
        "future",
    ] {
        check(&json!({"type":kind, "metadata":body, "payload":{"unknown":body}}));
    }
    for kind in crate::format::SILENT_ITEMS.iter().chain(&[
        "message",
        "function_call",
        "custom_tool_call",
        "local_shell_call",
    ]) {
        check(&json!({"type":"response_item", "metadata":body,
            "payload":{"type":kind, "unknown":body,"output":body}}));
    }
    for kind in crate::format::EVENTS {
        check(&json!({"type":"event_msg", "payload":{"type":kind,"unknown":body,
            "item":{"type":"UserMessage","content":[],"unknown":body}}}));
    }
    for kind in crate::format::ITEMS {
        check(&json!({"type":"event_msg", "payload":{"type":"item_completed",
            "item":{"type":kind,"unknown":body}}}));
    }
}

#[test]
fn decoded_arguments_are_structural_and_do_not_whitelist_nested_keys() {
    let arguments = json!({"command":["echo","hello"], "workdir":"/demo",
        "extra":{"cmd":"private-token","id":"private-token","n":2}});
    let raw = json!({"type":"response_item","payload":{"type":"function_call","name":"shell",
        "arguments":arguments.to_string()}});
    let archived: Value = serde_json::from_str(&super::archive_record(&raw.to_string())).unwrap();
    let decoded: Value = serde_json::from_str(archived["payload"]["arguments"].as_str().unwrap()).unwrap();
    assert_archive_structure(&arguments, &decoded);
    assert_eq!(decoded["command"], arguments["command"]);
    assert!(!decoded.to_string().contains("private-token"));
}
