use catch_domain::Event;
use serde_json::json;

#[test]
fn unreviewed_progress_and_completed_items_are_reported_by_the_product_parser() {
    for (payload, kind) in [
        (json!({"type":"future_progress"}), "event_msg:future_progress"),
        (json!({"type":"item_started", "item":{"type":"FutureItem"}}), "event_msg:item_started:FutureItem"),
        (
            json!({"type":"item_completed", "item":{"type":"FutureItem"}}),
            "event_msg:item_completed:FutureItem",
        ),
    ] {
        let raw = json!({"type":"event_msg", "payload":payload}).to_string();
        for record in [&raw, &catch_adapter_codex::archive_record(&raw)] {
            assert_eq!(
                catch_adapter_codex::parse_record(record).events,
                [Event::Unknown { record_type: kind.into(), metadata: false }]
            );
        }
    }
}

#[test]
fn tool_and_reasoning_events_already_supported_by_reduction_stay_silent() {
    for kind in [
        "agent_reasoning",
        "agent_reasoning_raw_content",
        "item_started",
        "exec_command_begin",
        "patch_apply_begin",
        "mcp_tool_call_end",
        "turn_diff",
    ] {
        let raw = json!({"type":"event_msg", "payload":{
            "type":kind, "item":{"type":"Reasoning"}
        }})
        .to_string();
        for record in [&raw, &catch_adapter_codex::archive_record(&raw)] {
            assert!(catch_adapter_codex::parse_record(record).events.is_empty(), "{kind}");
        }
    }
}
