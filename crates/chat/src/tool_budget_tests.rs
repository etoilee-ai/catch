//! A rejected notification leaves the same metadata usable by the live detail route.
use agent_client_protocol::v1::schema::SessionNotification;
use serde_json::{Value, json};

use super::{ChatError, state::Live, tests::setup};

fn packet(live: &Live, update: Value) -> Result<(), ChatError> {
    let mut envelope = json!({"sessionId":"session"});
    envelope["update"] = update;
    let notification: SessionNotification = serde_json::from_value(envelope).unwrap();
    let value = serde_json::to_value(notification.update).unwrap();
    live.edit(|state| state.update(&value))
}

#[test]
fn rejected_tool_output_remains_readable_through_the_failed_runtime_metadata_and_retries() {
    for (terminal, raw_remaining) in [(false, 7), (false, 1), (true, 7)] {
        let (chats, live, _, _) = setup(Some("session"));
        let (first, second, remaining, expected) = if terminal {
            (
                json!({"sessionUpdate":"tool_call_update", "toolCallId":"budget", "_meta":{
                "terminal_output_delta":{"terminal_id":"budget", "data":"stdout"}}}),
                json!({"sessionUpdate":"tool_call_update", "toolCallId":"budget", "_meta":{
                "terminal_exit":{"terminal_id":"budget", "exit_code":null, "signal":"S".repeat(1024)}}}),
                2084,
                "stdout",
            )
        } else {
            (
                json!({"sessionUpdate":"tool_call_update", "toolCallId":"budget", "rawOutput":"A"}),
                json!({"sessionUpdate":"tool_call_update", "toolCallId":"budget", "rawOutput":"new body"}),
                raw_remaining,
                "A",
            )
        };
        packet(&live, first).unwrap();
        let initial = live.changes(None);
        let before = initial.snapshot.entries[0].clone();
        let before_revision = live.state.lock().unwrap().next_detail_revision;
        live.edit(|state| state.bytes = super::state::MEMORY_LIMIT - remaining);
        let failure = packet(&live, second).unwrap_err();
        assert!(failure.to_string().contains("memory limit"));
        // The real notification handler fails the runtime and preserves its transcript.
        assert_eq!(live.changes(Some(initial.cursor)).cursor, initial.cursor);
        assert_eq!(live.state.lock().unwrap().next_detail_revision, before_revision);
        live.fail(failure);
        let view = live.snapshot();
        assert_eq!(view.phase, catch_domain::ChatPhase::Failed);
        assert_eq!(serde_json::to_value(&view.entries[0]).unwrap(), serde_json::to_value(&before).unwrap());
        let changes = live.changes(Some(initial.cursor));
        assert_eq!(changes.snapshot.phase, catch_domain::ChatPhase::Failed);
        for retry in 0..3 {
            assert_eq!(
                chats
                    .detail_versioned("runtime-1", &before.id, view.entries[0].detail_revision.as_deref())
                    .unwrap()
                    .raw,
                expected,
                "terminal={terminal}, retry={retry}: current live metadata must still read complete output"
            );
        }
        let state = live.state.lock().unwrap();
        assert_eq!(state.bytes, super::state::MEMORY_LIMIT - remaining);
        assert_eq!(state.details[&before.id].revision, before.detail_revision);
        assert_eq!(state.details[&before.id].terminal, before.terminal);
    }
}

#[test]
fn rejected_new_tool_keeps_the_preceding_reply_and_change_cursor() {
    let (_, live, _, _) = setup(Some("session"));
    live.edit(|state| state.view.phase = catch_domain::ChatPhase::Running);
    packet(&live, json!({"sessionUpdate":"agent_message_chunk", "content":{"type":"text", "text":"reply"}}))
        .unwrap();
    let before = serde_json::to_value(live.snapshot()).unwrap();
    let cursor = live.changes(None).cursor;
    let revision = live.state.lock().unwrap().next_detail_revision;
    live.edit(|state| state.bytes = super::state::MEMORY_LIMIT - 300);
    let failure = packet(
        &live,
        json!({"sessionUpdate":"tool_call", "toolCallId":"new",
        "title":"T".repeat(2000), "rawOutput":"new"}),
    )
    .unwrap_err();
    assert!(failure.to_string().contains("memory limit"));
    assert_eq!(serde_json::to_value(live.snapshot()).unwrap(), before);
    assert_eq!(live.changes(Some(cursor)).cursor, cursor);
    let state = live.state.lock().unwrap();
    assert_eq!(state.next_detail_revision, revision);
    assert_eq!(state.bytes, super::state::MEMORY_LIMIT - 300);
    assert!(state.details.is_empty());
    assert!(state.terminal_output.is_empty());
}

#[test]
fn failed_runtime_detail_packets_preserve_the_current_reader_contract() {
    let mut cases = serde_json::Map::new();
    for terminal in [false, true] {
        let (chats, live, _, _) = setup(Some("session"));
        let first = if terminal {
            json!({"sessionUpdate":"tool_call_update", "toolCallId":"budget", "status":"failed", "_meta":{
                "terminal_output_delta":{"terminal_id":"budget", "data":"stdout"}}})
        } else {
            json!({"sessionUpdate":"tool_call_update", "toolCallId":"budget", "status":"failed", "rawOutput":"A"})
        };
        packet(&live, first).unwrap();
        let initial = live.changes(None);
        let rejected = if terminal {
            json!({"sessionUpdate":"tool_call_update", "toolCallId":"budget", "_meta":{
                "terminal_exit":{"terminal_id":"budget", "exit_code":null, "signal":"S".repeat(1024)}}})
        } else {
            json!({"sessionUpdate":"tool_call_update", "toolCallId":"budget", "rawOutput":"new body"})
        };
        live.edit(|state| state.bytes = super::state::MEMORY_LIMIT - if terminal { 2084 } else { 7 });
        let error = packet(&live, rejected).unwrap_err();
        live.fail(error);
        let entry = live.snapshot().entries.remove(0);
        let detail =
            chats.detail_versioned("runtime-1", &entry.id, entry.detail_revision.as_deref()).unwrap().raw;
        assert_eq!(detail, if terminal { "stdout" } else { "A" });
        let failed = live.changes(Some(initial.cursor));
        cases.insert(
            if terminal { "terminal" } else { "raw" }.into(),
            json!({"frames":[initial,failed], "detail":detail, "retained_revision":entry.detail_revision}),
        );
    }
    let actual = serde_json::to_value(cases).unwrap();
    let path =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/tests/data/tool-budget-deltas.json");
    if std::env::var_os("UPDATE_TOOL_BUDGET_BRIDGE").is_some() {
        std::fs::write(&path, serde_json::to_string_pretty(&actual).unwrap() + "\n").unwrap();
    }
    let expected: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    assert_eq!(actual, expected, "budget failure UI packets remain the real SDK/reducer output");
}

#[test]
fn signal_facts_charge_both_retained_and_visible_copies_at_the_exact_limit() {
    let signal = "S".repeat(1024);
    let footer = format!("\n\n{{\"exit_code\":null,\"signal\":\"{signal}\"}}");
    // The raw footer and the two owned signal strings grow independently of the output prefix.
    let required = footer.len() + signal.len() * 2;
    for spare in [required, required - 1] {
        let (chats, live, _, _) = setup(Some("session"));
        packet(
            &live,
            json!({"sessionUpdate":"tool_call_update", "toolCallId":"signal",
            "_meta":{"terminal_output_delta":{"terminal_id":"signal", "data":"stdout"}}}),
        )
        .unwrap();
        let initial = live.changes(None);
        let old = initial.snapshot.entries[0].clone();
        live.edit(|state| state.bytes = super::state::MEMORY_LIMIT - spare);
        let old_counter = live.state.lock().unwrap().next_detail_revision;
        let result = packet(
            &live,
            json!({"sessionUpdate":"tool_call_update", "toolCallId":"signal",
            "_meta":{"terminal_exit":{"terminal_id":"signal", "exit_code":null, "signal":signal}}}),
        );
        if spare == required {
            result.unwrap();
            let current = live.snapshot().entries.remove(0);
            assert_eq!(live.state.lock().unwrap().bytes, super::state::MEMORY_LIMIT);
            assert_eq!(current.terminal.as_ref().unwrap().signal.as_deref(), Some(signal.as_str()));
            assert_eq!(
                chats
                    .detail_versioned("runtime-1", &current.id, current.detail_revision.as_deref())
                    .unwrap()
                    .raw,
                format!("stdout{footer}")
            );
            assert!(matches!(
                chats.detail_versioned("runtime-1", &old.id, old.detail_revision.as_deref()),
                Err(ChatError::DetailChanged)
            ));
        } else {
            assert!(matches!(result, Err(ChatError::Issue(catch_domain::ChatIssue::MemoryLimit))));
            assert_eq!(
                serde_json::to_value(live.snapshot().entries.remove(0)).unwrap(),
                serde_json::to_value(&old).unwrap()
            );
            assert_eq!(live.changes(Some(initial.cursor)).cursor, initial.cursor);
            let state = live.state.lock().unwrap();
            assert_eq!(state.bytes, super::state::MEMORY_LIMIT - spare);
            assert_eq!(state.next_detail_revision, old_counter);
            assert_eq!(state.details[&old.id].terminal, old.terminal);
            assert_eq!(state.terminal_output[&old.id], "stdout".len());
            drop(state);
            assert_eq!(
                chats.detail_versioned("runtime-1", &old.id, old.detail_revision.as_deref()).unwrap().raw,
                "stdout"
            );
        }
    }
}

#[test]
fn an_ordinary_replacement_clears_retained_terminal_interpretation_even_for_equal_bytes() {
    let (chats, live, _, _) = setup(Some("session"));
    packet(&live, json!({"sessionUpdate":"tool_call_update", "toolCallId":"plain", "rawOutput":"A"}))
        .unwrap();
    live.edit(|state| {
        let facts = catch_domain::ChatTerminal { output_utf16: Some(1), exit_code: Some(7), signal: None };
        state.details.get_mut("tool-plain").unwrap().terminal = Some(facts.clone());
        state.view.entries[0].terminal = Some(facts);
    });
    let old = live.snapshot().entries.remove(0);
    packet(&live, json!({"sessionUpdate":"tool_call_update", "toolCallId":"plain", "rawOutput":"A"}))
        .unwrap();
    let current = live.snapshot().entries.remove(0);
    assert_eq!(current.terminal, None);
    assert_ne!(current.detail_revision, old.detail_revision);
    assert_eq!(
        chats.detail_versioned("runtime-1", &current.id, current.detail_revision.as_deref()).unwrap().raw,
        "A"
    );
    assert!(matches!(
        chats.detail_versioned("runtime-1", &old.id, old.detail_revision.as_deref()),
        Err(ChatError::DetailChanged)
    ));
}
