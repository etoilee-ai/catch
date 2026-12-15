//! Constructed structural cases; these are not recordings of human queue delivery.
use catch_adapter_claude_code::{archive_record, parse_record};
use serde_json::{Value, json};

#[test]
fn queued_delivery_identity_and_injection_metadata_survive_reduction() {
    for origin in [json!({"kind":"human"}), json!({"kind":"peer"}), Value::Null] {
        let raw = json!({"type":"attachment", "uuid":"record", "parentUuid":"parent",
            "attachment":{"type":"queued_command", "origin":origin, "prompt":"words",
                "source_uuid":"input", "delivery_id":"delivery", "isMeta":true,
                "timestamp":"2026-11-25T00:00:00Z", "commandMode":"prompt", "runId":"run",
                "forwardedIntent":{"lineage":"lineage", "source":"relay"}}});
        let archived: Value = serde_json::from_str(&archive_record(&raw.to_string())).unwrap();
        for field in
            ["source_uuid", "delivery_id", "isMeta", "timestamp", "commandMode", "runId", "forwardedIntent"]
        {
            assert_eq!(archived["attachment"][field], raw["attachment"][field], "{field}");
        }
        assert_eq!(archived["parentUuid"], raw["parentUuid"]);
        assert_eq!(parse_record(&raw.to_string()).events, parse_record(&archived.to_string()).events);
        if origin["kind"] != "human" {
            assert!(!archived.to_string().contains("words"));
        }
    }
}

#[test]
fn envelopes_keep_source_links_and_compaction_reconnection() {
    let raw = json!({"type":"system", "subtype":"compact_boundary", "uuid":"boundary",
        "parentUuid":null, "logicalParentUuid":"previous", "sourceToolAssistantUUID":"assistant",
        "sourceToolUseID":"tool", "toolUseID":"tool", "promptSource":"typed",
        "turnOrigin":"human", "turnAttributionKey":"turn", "turnPosition":2, "requestId":"req",
        "compactMetadata":{"preservedSegment":{"headUuid":"head", "tailUuid":"tail", "anchorUuid":"summary"},
            "preservedMessages":{"uuids":["head","tail"], "anchorUuid":"summary"}}});
    let archived: Value = serde_json::from_str(&archive_record(&raw.to_string())).unwrap();
    assert_eq!(archived, raw);
}

#[test]
fn queue_removal_and_unknown_queued_metadata_remain_distinct() {
    let raw = json!({"type":"queue-operation", "operation":"remove", "reason":"absorbed_mid_turn",
        "deliveryId":"delivery", "commandUuid":"input", "content":"private queue copy"});
    let archived: Value = serde_json::from_str(&archive_record(&raw.to_string())).unwrap();
    for field in ["operation", "reason", "deliveryId", "commandUuid"] {
        assert_eq!(archived[field], raw[field]);
    }
    assert!(archived["content"]["$stripped"].is_object());
    let markers = ["first", "second", "first"].map(|flag| {
        let raw = json!({"type":"attachment", "attachment":{"type":"queued_command",
            "origin":{"kind":"peer", "body":"private peer body", "handbackReportText":"private report"},
            "prompt":"private notification", "source_uuid":"input", "futureFlag":flag,
            "futureBody":{"text":"private future body", "count":2, "urgent":true}}});
        let archived = archive_record(&raw.to_string());
        let value: Value = serde_json::from_str(&archived).unwrap();
        assert_eq!(value["attachment"]["futureBody"]["count"], 2);
        assert_eq!(value["attachment"]["futureBody"]["urgent"], true);
        assert!(value["attachment"]["futureBody"]["text"]["$stripped"].is_object());
        assert!(!archived.contains("private") && !archived.contains(flag), "{archived}");
        assert!(parse_record(&archived).events.is_empty());
        value["attachment"]["futureFlag"].clone()
    });
    assert_ne!(markers[0], markers[1]);
    assert_eq!(markers[0], markers[2]);
}

#[test]
fn nonhuman_queued_payloads_stay_private_even_when_their_shape_is_unknown() {
    for prompt in [
        json!(["private notification"]),
        json!([{"type":"future-block", "body":"private notification"}]),
        json!({"future":"private notification"}),
    ] {
        let raw = json!({"type":"attachment", "attachment":{"type":"queued_command",
            "source_uuid":"input", "origin":{"kind":"peer"}, "prompt":prompt}});
        let archived = archive_record(&raw.to_string());
        assert!(!archived.contains("private notification"), "{archived}");
        assert!(parse_record(&archived).events.is_empty());
    }
}
