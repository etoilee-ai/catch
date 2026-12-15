//! Constructed privacy regressions, not recordings of real sessions.
use catch_adapter_claude_code::archive_record;
use serde_json::{Value, json};

#[test]
fn known_attachments_keep_structure_but_never_unknown_string_values() {
    let raw = json!({"type":"attachment", "attachment":{"type":"skill_listing",
        "source_uuid":"input", "items":[{"name":"short-token", "enabled":true, "n":3}],
        "future":{"id":"short-token", "body":"short-token"}}, "rendered":false});
    let archived: Value = serde_json::from_str(&archive_record(&raw.to_string())).unwrap();
    assert_eq!(archived["attachment"]["items"][0]["enabled"], true);
    assert_eq!(archived["attachment"]["items"][0]["n"], 3);
    assert_eq!(archived["rendered"], false);
    assert!(!archived.to_string().contains("short-token"));
}
