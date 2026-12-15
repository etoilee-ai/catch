use crate::tests::setup_with;
use catch_domain::{ChatKind, ChatPhase};
use serde_json::json;

#[test]
fn primers_and_appended_or_in_place_messages_keep_history_out_of_deltas() {
    let (_, live, _, _) = setup_with(None, |c| c);
    live.edit(|s| s.text(ChatKind::Assistant, &"history".repeat(30000))).unwrap();
    let before = live.changes(None);
    live.edit(|s| s.update_v2(&json!({"sessionUpdate":"agent_message","messageId":"new","content":[]})))
        .unwrap();
    let primer = live.changes(Some(before.cursor));
    assert!(!primer.reset);
    assert!(primer.changes.is_empty());
    for text in ["first", "replacement"] {
        let before = live.changes(None);
        live.edit(|s| s.update_v2(&json!({"sessionUpdate":"agent_message","messageId":"new","content":[{"type":"text","text":text},{"type":"text","text":"second"}]}))).unwrap();
        let delta = live.changes(Some(before.cursor));
        assert!(!delta.reset);
        assert!(delta.snapshot.entries.is_empty());
        assert_eq!(delta.changes.len(), 2);
        assert!(serde_json::to_vec(&delta).unwrap().len() < 3000);
        assert_eq!(live.snapshot().entries[1].text, text);
    }
    let before = live.changes(None);
    live.edit(|s| s.update_v2(&json!({"sessionUpdate":"agent_message","messageId":"new","content":[]})))
        .unwrap();
    assert!(live.changes(Some(before.cursor)).reset, "removing existing entries still resets positions");
}

#[test]
fn whole_messages_replace_chunks_and_reset_positions_without_touching_the_source_baseline() {
    let (_, live, _, _) = setup_with(None, |c| c);
    live.edit(|s| {
        s.view.phase = ChatPhase::Running;
        s.update_v2(&json!({"sessionUpdate":"agent_message_chunk","messageId":"m","content":{"type":"text","text":"draft"}})).unwrap();
        s.update_v2(&json!({"sessionUpdate":"tool_call_update","toolCallId":"t","title":"Read"})).unwrap();
        s.update_v2(&json!({"sessionUpdate":"agent_message_chunk","messageId":"m","content":{"type":"text","text":" more"}})).unwrap();
    });
    assert_eq!(live.snapshot().entries[0].text, "draft more");
    let cursor = live.changes(None).cursor;
    live.edit(|s| s.update_v2(&json!({"sessionUpdate":"agent_message","messageId":"m","content":[{"type":"text","text":"final"},{"type":"text","text":"second"}]}))).unwrap();
    let delta = live.changes(Some(cursor));
    assert!(delta.reset);
    assert_eq!(
        delta.snapshot.entries.iter().map(|e| e.text.as_str()).collect::<Vec<_>>(),
        ["final", "second", ""]
    );
    live.edit(|s| {
        s.live_start = s.view.entries.len();
        s.update_v2(&json!({"sessionUpdate":"agent_message","messageId":"m","content":[]})).unwrap();
    });
    assert_eq!(live.snapshot().entries.len(), 3);
}

#[test]
fn tool_patches_clear_fields_and_replace_nested_metadata_without_stale_details() {
    let (_, live, _, _) = setup_with(None, |c| c);
    live.edit(|s| {
        s.update_v2(&json!({"sessionUpdate":"tool_call_update","toolCallId":"t","title":"Read","name":"read_file","rawInput":{"path":"/a"},"content":[{"type":"content","content":{"type":"text","text":"output"}}],"locations":[{"path":"/a"}],"_meta":{"keep":true,"nested":{"a":1},"remove":true}})).unwrap();
    });
    let first = live.snapshot().entries[0].detail_revision.clone();
    live.edit(|s| s.update_v2(&json!({"sessionUpdate":"tool_call_update","toolCallId":"t","status":"completed","_meta":{"nested":{"b":2},"remove":null}}))).unwrap();
    assert_eq!(live.snapshot().entries[0].detail_revision, first);
    live.edit(|s| {
        let wire = serde_json::to_value(&s.v2.tools["t"].wire).unwrap();
        assert_eq!(wire["_meta"], json!({"keep":true,"nested":{"b":2}}));
        s.update_v2(&json!({"sessionUpdate":"tool_call_update","toolCallId":"t","title":null,"name":null,"rawInput":null,"content":null,"locations":null})).unwrap();
        assert!(!s.details.contains_key("tool-t"));
    });
    let row = &live.snapshot().entries[0];
    assert!(row.title.is_empty());
    assert!(row.text.is_empty());
    assert!(row.paths.is_empty());
    assert!(row.tool.as_ref().unwrap().target.is_none());
    assert!(row.detail_revision.is_none());
}

#[test]
fn terminal_bytes_can_precede_ownership_and_split_utf8_and_snapshots_replace_output() {
    let (_, live, _, _) = setup_with(None, |c| c);
    live.edit(|s| {
        s.update_v2(&json!({"sessionUpdate":"terminal_output_chunk","terminalId":"term","data":"4oI="})).unwrap();
        s.update_v2(&json!({"sessionUpdate":"tool_call_update","toolCallId":"t","kind":"execute","content":[{"type":"terminal","terminalId":"term"}]})).unwrap();
        s.update_v2(&json!({"sessionUpdate":"terminal_output_chunk","terminalId":"term","data":"rA=="})).unwrap();
    });
    assert_eq!(live.snapshot().entries[0].text, "€");
    live.edit(|s| {
        s.update_v2(&json!({"sessionUpdate":"terminal_update","terminalId":"term","output":{"data":"b2sK"},"exitStatus":{"exitCode":7}})).unwrap();
        assert_eq!(s.details["tool-t"].text,"ok\n");
    });
    let snapshot = live.snapshot();
    assert_eq!(snapshot.entries[0].kind, ChatKind::Tool);
    assert_eq!(snapshot.entries[0].text, "ok\n");
    assert_eq!(snapshot.entries[0].terminal.as_ref().unwrap().exit_code, Some(7));
    live.edit(|s| s.update_v2(&json!({"sessionUpdate":"tool_call_update","toolCallId":"t","content":null})))
        .unwrap();
    assert!(live.snapshot().entries[0].terminal.is_none());
}

#[test]
fn refused_tool_replacements_leave_the_published_entry_and_cursor_intact() {
    let (_, live, _, _) = setup_with(None, |c| c);
    live.edit(|s| {
        s.update_v2(&json!({"sessionUpdate":"tool_call_update","toolCallId":"t","title":"before"}))
    })
    .unwrap();
    let before = live.changes(None);
    live.edit(|s| {
        s.bytes = crate::state::MEMORY_LIMIT;
        assert!(
            s.update_v2(&json!({"sessionUpdate":"tool_call_update","toolCallId":"t","title":"longer after"}))
                .is_err()
        );
    });
    let after = live.changes(Some(before.cursor));
    assert!(after.changes.is_empty());
    assert_eq!(live.snapshot().entries[0].title, "before");
}

#[test]
fn replacing_a_reply_and_removing_an_earlier_plan_preserve_final_reply_evidence() {
    for remove_plan in [false, true] {
        let (_, live, _, _) = setup_with(None, |c| c);
        live.edit(|s| {
            s.view.phase = ChatPhase::Running;
            if remove_plan { s.update_v2(&json!({"sessionUpdate":"plan_update","plan":{"type":"items","planId":"p","entries":[]}})).unwrap(); }
            s.update_v2(&json!({"sessionUpdate":"agent_message_chunk","messageId":"m","content":{"type":"text","text":"draft"}})).unwrap();
            s.update_v2(&json!({"sessionUpdate":"agent_message","messageId":"m","content":[{"type":"text","text":"final"}]})).unwrap();
            if remove_plan { s.update_v2(&json!({"sessionUpdate":"plan_removed","planId":"p"})).unwrap(); }
            s.mark_final_reply();
        });
        assert_eq!(
            live.snapshot().entries.last().unwrap().reply_stage,
            Some(catch_domain::ChatReplyStage::Final)
        );
    }
}

#[test]
fn streamed_terminal_retains_only_the_readable_prefix_and_materializes_diagnostics_on_read() {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    let (chats, live, _, _) = setup_with(None, |c| c);
    let chunk = "x".repeat(4096);
    live.edit(|s| {
        s.update_v2(&json!({"sessionUpdate":"tool_call_update","toolCallId":"t","content":[{"type":"terminal","terminalId":"term"}]})).unwrap();
        for _ in 0..5120 {
            s.update_v2(&json!({"sessionUpdate":"terminal_output_chunk","terminalId":"term","data":STANDARD.encode(chunk.as_bytes())})).unwrap();
        }
        assert_eq!(s.details["tool-t"].text.len(),chunk.len()*5120,"streaming must not rebuild a base64 footer");
    });
    let revision = live.snapshot().entries[0].detail_revision.clone();
    let detail = chats.detail_versioned("runtime-1", "tool-t", revision.as_deref()).unwrap();
    let output = chunk.repeat(5120);
    assert!(detail.raw.starts_with(&output));
    let footer: serde_json::Value = serde_json::from_str(&detail.raw[output.len() + 2..]).unwrap();
    assert_eq!(footer["output"]["data"], STANDARD.encode(output.as_bytes()));
    assert_eq!(live.snapshot().entries[0].detail_bytes as usize, detail.raw.len());
    live.edit(|s| {
        s.bytes = crate::state::MEMORY_LIMIT;
        assert!(
            s.update_v2(&json!({"sessionUpdate":"terminal_output_chunk","terminalId":"term","data":"YQ=="}))
                .is_err()
        );
    });
    let retained = chats.detail_versioned("runtime-1", "tool-t", revision.as_deref()).unwrap();
    assert_eq!(retained, detail);
}
