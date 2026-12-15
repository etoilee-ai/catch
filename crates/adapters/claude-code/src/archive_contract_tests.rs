//! Constructed coverage of every reviewed record and attachment discriminator.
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
    let unknown = json!({"id":"private-token", "text":"private-token",
        "items":[{"name":"private-token","n":2,"enabled":true}], "empty":null});
    for kind in crate::format::SILENT_TYPES.iter().chain(&["user", "assistant", "attachment", "future"]) {
        check(&json!({"type":kind, "sessionId":"s", "unknown":unknown,
            "message":{"role":"user","content":[],"usage":{"cache":2,"label":"private-token"}},
            "toolUseResult":{"type":"create", "filePath":"/demo/a","unknown":unknown},
            "attachment":{"type":"date","unknown":unknown}}));
    }
    for kind in crate::format::ATTACHMENTS {
        check(&json!({"type":"attachment", "attachment":{"type":kind,
            "source_uuid":"input", "delivery_id":"delivery", "unknown":unknown,
            "origin":{"kind":"peer","body":"private-token"}, "prompt":"private-token"}}));
    }
}

#[test]
fn a_whitelisted_key_does_not_whitelist_new_nested_payloads() {
    check(&json!({"type":"user", "uuid":{"id":"private-token"}, "message":{
        "role":"user", "content":[{"type":"tool_result","tool_use_id":"tool",
            "content":{"type":"private-token","text":"private-token","items":[1,true,null]}}],
        "id":{"text":"private-token"}}, "toolUseResult":{
            "type":{"text":"private-token"}, "filePath":{"body":"private-token"}}}));
}
