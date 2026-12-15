use std::collections::BTreeMap;

use super::*;
use crate::state::MEMORY_LIMIT;

fn packet(value: &Value) -> Value {
    let notification: SessionNotification =
        serde_json::from_value(json!({"sessionId":"session", "update":value})).unwrap();
    serde_json::to_value(notification.update).unwrap()
}

fn apply(live: &Live, value: &Value) -> Result<(), ChatError> {
    let value = packet(value);
    live.edit(|state| state.update(&value))
}

fn ledger(live: &Live) -> (Value, Option<catch_domain::ChatRunEnd>) {
    let view = live.snapshot();
    let cursor = live.changes(None).cursor;
    let state = live.state.lock().unwrap();
    let details: BTreeMap<_, _> = state
        .details
        .iter()
        .map(|(id, detail)| {
            (
                id,
                json!({"text":detail.text, "revision":detail.revision, "format":detail.format,
                "terminal":detail.terminal}),
            )
        })
        .collect();
    let snapshot = json!({
        "view":view, "details":details, "terminal":state.terminal_output,
        "bytes":state.bytes, "nextRevision":state.next_detail_revision,
        "cursor":cursor, "latest":state.changes.latest_index(),
        "nextRequest":state.next_request, "initialPrompt":state.initial_prompt,
        "liveStart":state.live_start, "stopping":state.stopping
    });
    (snapshot, state.run_end.clone())
}

fn seed(live: &Live, terminal: bool) {
    live.edit(|state| state.view.phase = ChatPhase::Running);
    let update = if terminal {
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"budget",
            "_meta":{"terminal_output_delta":{"terminal_id":"budget", "data":"A"}}})
    } else {
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"budget", "rawOutput":"A"})
    };
    apply(live, &update).unwrap();
}

#[test]
fn rejected_raw_updates_leave_the_failed_transcript_and_charge_unchanged() {
    for remaining in [1, 7] {
        for value in [json!("new body"), json!([{"type":"text", "text":"new body"}])] {
            let (chats, live, _, _) = setup(Some("session"));
            seed(&live, false);
            let old = live.snapshot().entries.remove(0);
            live.edit(|state| state.bytes = MEMORY_LIMIT - remaining);
            let before = ledger(&live);
            let error = apply(
                &live,
                &json!({"sessionUpdate":"tool_call_update", "toolCallId":"budget", "rawOutput":value}),
            )
            .unwrap_err();
            assert!(matches!(error, ChatError::Issue(catch_domain::ChatIssue::MemoryLimit)));
            assert_eq!(ledger(&live), before);
            live.fail(error);
            assert_eq!(live.snapshot().phase, ChatPhase::Failed);
            assert_eq!(
                chats.detail_versioned("runtime-1", &old.id, old.detail_revision.as_deref()).unwrap().raw,
                "A"
            );
        }
    }
}

#[test]
fn rejected_new_tools_create_neither_blank_rows_nor_premature_interim_replies() {
    for terminal in [false, true] {
        let (_, live, _, _) = setup(Some("session"));
        live.edit(|state| {
            state.view.phase = ChatPhase::Running;
            state.text(ChatKind::Assistant, "still working").unwrap();
            state.bytes = MEMORY_LIMIT - 300;
        });
        let before = ledger(&live);
        let mut update = json!({"sessionUpdate":"tool_call", "toolCallId":"new",
            "title":"title".repeat(200), "kind":"execute"});
        if terminal {
            update["_meta"] = json!({"terminal_output_delta":{"terminal_id":"new", "data":"new body"}});
        } else {
            update["rawOutput"] = json!("new body");
        }
        assert!(matches!(apply(&live, &update), Err(ChatError::Issue(catch_domain::ChatIssue::MemoryLimit))));
        assert_eq!(ledger(&live), before);
        assert_eq!(live.snapshot().entries.len(), 1);
        assert_eq!(live.snapshot().entries[0].reply_stage, None);
    }
}

#[test]
fn rejected_terminal_chunks_keep_the_previous_body_boundary_and_metadata() {
    for meta in [
        json!({"terminal_output_delta":{"terminal_id":"budget", "data":"BC"}}),
        json!({"terminal_exit":{"terminal_id":"budget", "exit_code":9, "signal":null}}),
    ] {
        let (chats, live, _, _) = setup(Some("session"));
        seed(&live, true);
        apply(
            &live,
            &json!({"sessionUpdate":"tool_call_update", "toolCallId":"budget",
                "_meta":{"terminal_exit":{"terminal_id":"budget", "exit_code":7, "signal":null}}}),
        )
        .unwrap();
        let old = live.snapshot().entries.remove(0);
        let body = "A\n\n{\"exit_code\":7,\"signal\":null}";
        assert_eq!(
            chats.detail_versioned("runtime-1", &old.id, old.detail_revision.as_deref()).unwrap().raw,
            body
        );
        live.edit(|state| state.bytes = MEMORY_LIMIT - 3);
        let before = ledger(&live);
        let error = apply(
            &live,
            &json!({"sessionUpdate":"tool_call_update", "toolCallId":"budget", "status":"completed",
                "title":"new title", "locations":[{"path":"/worktree/exact/new/path"}], "_meta":meta}),
        )
        .unwrap_err();
        assert!(matches!(error, ChatError::Issue(catch_domain::ChatIssue::MemoryLimit)));
        assert_eq!(ledger(&live), before);
        live.fail(error);
        assert_eq!(live.snapshot().entries[0].detail_revision, old.detail_revision);
        assert_eq!(
            chats.detail_versioned("runtime-1", &old.id, old.detail_revision.as_deref()).unwrap().raw,
            body
        );
    }
}

#[test]
fn rejected_first_terminal_ownership_keeps_literal_and_structured_details() {
    for value in [json!("same"), json!({"kind":"structured"})] {
        let (chats, live, _, _) = setup(Some("session"));
        apply(&live, &json!({"sessionUpdate":"tool_call_update", "toolCallId":"budget", "rawOutput":value}))
            .unwrap();
        let old = live.snapshot().entries.remove(0);
        let body = chats.detail_versioned("runtime-1", &old.id, old.detail_revision.as_deref()).unwrap().raw;
        live.edit(|state| state.bytes = MEMORY_LIMIT);
        let before = ledger(&live);
        let update = json!({"sessionUpdate":"tool_call_update", "toolCallId":"budget",
            "content":[{"type":"terminal", "terminalId":"budget"}],
            "_meta":{"terminal_output_delta":{"terminal_id":"budget", "data":body}}});
        assert!(matches!(apply(&live, &update), Err(ChatError::Issue(catch_domain::ChatIssue::MemoryLimit))));
        assert_eq!(ledger(&live), before);
        assert_eq!(
            chats.detail_versioned("runtime-1", &old.id, old.detail_revision.as_deref()).unwrap().raw,
            body
        );
    }
}

#[test]
fn exact_combined_budget_admits_replacements_and_one_byte_less_preserves_the_old_version() {
    for terminal in [false, true] {
        let update = if terminal {
            json!({"sessionUpdate":"tool_call_update", "toolCallId":"budget", "title":"new title",
                "_meta":{"terminal_output_delta":{"terminal_id":"budget", "data":"BC"}}})
        } else {
            json!({"sessionUpdate":"tool_call_update", "toolCallId":"budget", "title":"new title",
                "rawOutput":"ABC"})
        };
        let (_, measured, _, _) = setup(Some("session"));
        seed(&measured, terminal);
        let before_bytes = measured.state.lock().unwrap().bytes;
        apply(&measured, &update).unwrap();
        let required = measured.state.lock().unwrap().bytes - before_bytes;
        assert!(required > 0);
        for spare in [required, required - 1] {
            let (chats, live, _, _) = setup(Some("session"));
            seed(&live, terminal);
            let old = live.snapshot().entries.remove(0);
            live.edit(|state| state.bytes = MEMORY_LIMIT - spare);
            let before = ledger(&live);
            let result = apply(&live, &update);
            if spare == required {
                result.unwrap();
                let current = live.snapshot().entries.remove(0);
                assert_eq!(live.state.lock().unwrap().bytes, MEMORY_LIMIT);
                assert_ne!(current.detail_revision, old.detail_revision);
                assert_eq!(
                    chats
                        .detail_versioned("runtime-1", &current.id, current.detail_revision.as_deref())
                        .unwrap()
                        .raw,
                    "ABC"
                );
                assert!(matches!(
                    chats.detail_versioned("runtime-1", &old.id, old.detail_revision.as_deref()),
                    Err(ChatError::DetailChanged)
                ));
            } else {
                assert!(matches!(result, Err(ChatError::Issue(catch_domain::ChatIssue::MemoryLimit))));
                assert_eq!(ledger(&live), before);
                assert_eq!(
                    chats.detail_versioned("runtime-1", &old.id, old.detail_revision.as_deref()).unwrap().raw,
                    "A"
                );
            }
        }
    }
}

#[test]
fn format_only_replacements_and_identical_updates_work_at_the_budget_limit() {
    let (chats, live, _, _) = setup(Some("session"));
    apply(
        &live,
        &json!({"sessionUpdate":"tool_call_update", "toolCallId":"budget", "rawOutput":{"kind":"structured"}}),
    )
    .unwrap();
    let old = live.snapshot().entries.remove(0);
    let body = chats.detail_versioned("runtime-1", &old.id, old.detail_revision.as_deref()).unwrap().raw;
    live.edit(|state| state.bytes = MEMORY_LIMIT);
    let update = json!({"sessionUpdate":"tool_call_update", "toolCallId":"budget", "rawOutput":body});
    apply(&live, &update).unwrap();
    let current = live.snapshot().entries.remove(0);
    assert_eq!(current.detail_format, Some(catch_domain::ChatDetailFormat::Text));
    assert_ne!(current.detail_revision, old.detail_revision);
    assert!(matches!(
        chats.detail_versioned("runtime-1", &old.id, old.detail_revision.as_deref()),
        Err(ChatError::DetailChanged)
    ));
    apply(&live, &update).unwrap();
    let same = live.snapshot().entries.remove(0);
    assert_eq!(same.detail_revision, current.detail_revision);
    assert_eq!(live.state.lock().unwrap().bytes, MEMORY_LIMIT);
    assert_eq!(
        chats.detail_versioned("runtime-1", &same.id, same.detail_revision.as_deref()).unwrap().raw,
        body
    );
}
