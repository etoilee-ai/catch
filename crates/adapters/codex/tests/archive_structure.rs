//! Constructed structural/privacy cases, not official-reader rollback validation.
use catch_adapter_codex::{archive_record, parse_record};
use serde_json::{Value, json};

#[test]
fn payloads_keep_structure_without_leaking_unlisted_strings() {
    for raw in [
        json!({"type":"compacted", "metadata":{"history_sequence":4,"token":"short-secret"},
            "payload":{"message":"short-secret", "replacement_history":[{"type":"message",
                "role":"user", "content":[{"type":"input_text","text":"short-secret"}]}]}}),
        json!({"type":"response_item", "payload":{"type":"function_call_output",
            "call_id":"call", "output":{"id":"short-secret", "content":[{"text":"short-secret","n":2}]}}}),
        json!({"type":"session_meta", "payload":{"id":"session", "cwd":"/demo",
            "base_instructions":{"text":"short-secret", "flags":[true,3,null]}}}),
    ] {
        let archived: Value = serde_json::from_str(&archive_record(&raw.to_string())).unwrap();
        catch_source::archive_contract::assert_archive_structure(&raw, &archived);
        assert!(!archived.to_string().contains("short-secret"));
        assert_eq!(parse_record(&raw.to_string()).events, parse_record(&archived.to_string()).events);
    }
}
