use catch_adapter_codex::{archive_record, parse_record};
use catch_domain::{InputOrigin, OriginEvidence};
use serde_json::json;

#[test]
fn canonical_user_roles_and_native_ids_do_not_prove_human_authorship() {
    let body = "Controlled subscription metering trial. Output exactly the integers 1 through 128.";
    for payload in [
        json!({"type":"user_message", "id":"native-1", "message":body}),
        json!({"type":"item_completed", "item":{"type":"UserMessage", "id":"native-1",
            "content":[{"type":"text", "text":body}]}}),
    ] {
        let raw = json!({"type":"event_msg", "payload":payload}).to_string();
        let parsed = parse_record(&raw);
        assert_eq!(parsed.input.origin, InputOrigin::Unknown);
        assert_eq!(parsed.input.evidence, OriginEvidence::LegacyUserRecord);
        assert_eq!(parsed.input.source_input_id.as_deref(), Some("native-1"));
        assert_eq!(parse_record(&archive_record(&raw)), parsed);
        assert_eq!(parsed.events.len(), 1);
    }
}

#[test]
fn an_absent_native_id_never_becomes_a_text_or_time_fingerprint() {
    let raw = json!({"type":"event_msg", "timestamp":"2026-11-20T09:00:00Z",
        "payload":{"type":"user_message", "message":"Run the test suite"}})
    .to_string();
    assert_eq!(parse_record(&raw).input.source_input_id, None);
    assert_eq!(parse_record(&archive_record(&raw)).input.source_input_id, None);
}

#[test]
fn app_server_client_ids_are_distinct_from_item_ids_and_survive_archive_reduction() {
    for payload in [
        json!({"type":"user_message","id":"item-id","client_id":"insertion-id","message":"request"}),
        json!({"type":"item_completed","item":{"type":"UserMessage","id":"item-id","client_id":"insertion-id","content":[{"type":"text","text":"request"}]}}),
    ] {
        let raw = json!({"type":"event_msg","payload":payload}).to_string();
        let parsed = parse_record(&raw);
        assert_eq!(parsed.input.source_input_id.as_deref(), Some("insertion-id"));
        assert_eq!(parsed.input.origin, InputOrigin::Unknown);
        assert_eq!(parse_record(&archive_record(&raw)), parsed);
    }
}
