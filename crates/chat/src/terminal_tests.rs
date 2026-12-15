use agent_client_protocol::v1::schema::SessionNotification;
use catch_domain::{ChatPhase, ChatReplyStage};
use serde_json::{Value, json};

use super::{state::Live, tests::setup};

// Captured from the pinned 2.8.0 renderer/reporter with controlled facts, not a model or session.
// Package: https://registry.npmjs.org/@agentclientprotocol/codex-acp/-/codex-acp-2.8.0.tgz
// SHA-256: 4c281cfc52d7ba5b2584755343bd68392d0bd92240bdf3968ea73a9a6fea5782.
fn captured(streamed: bool) -> Vec<Value> {
    let sample: Value = serde_json::from_str(include_str!("tests/data/codex-terminal-2.8.0.json")).unwrap();
    sample[if streamed { "streamed" } else { "unstreamed" }].as_array().unwrap().clone()
}

fn apply(live: &Live, update: Value) {
    // Exercise the same typed SDK round trip as the notification handler, including extension meta.
    let mut envelope = json!({"sessionId":"session"});
    envelope["update"] = update;
    let notification: SessionNotification = serde_json::from_value(envelope).unwrap();
    let update = serde_json::to_value(notification.update).unwrap();
    live.edit(|state| state.update(&update)).unwrap();
}

fn meta(id: &str, key: &str, data: &str) -> Value {
    json!({"sessionUpdate":"tool_call_update", "toolCallId":id,
        "_meta":{key: {"terminal_id":id, "data":data}}})
}

#[test]
fn pinned_streamed_and_unstreamed_failures_are_readable_without_reconnecting() {
    for streamed in [true, false] {
        let (chats, live, _, _) = setup(Some("session"));
        live.edit(|state| state.view.phase = ChatPhase::Running);
        let updates = captured(streamed);
        let command = updates[0]["rawInput"]["command"].as_str().unwrap().to_owned();
        for update in updates {
            apply(&live, update);
        }
        let view = live.snapshot();
        assert_eq!(view.entries.len(), 1);
        let tool = &view.entries[0];
        assert_eq!(tool.status, "failed");
        assert!(
            tool.text.contains("QA-ERROR\n"),
            "terminal output must be readable before reconnecting (docs/agent-format-drift.md)"
        );
        assert!(!tool.text.contains("terminalId"));
        let detail = chats.detail("runtime-1", &tool.id).unwrap();
        assert!(detail.starts_with("QA-ERROR\n"));
        let exit: Value = serde_json::from_str(detail.lines().last().unwrap()).unwrap();
        assert_eq!(exit["exit_code"], 7);
        assert!(exit["signal"].is_null());
        assert_eq!(tool.detail_bytes as usize, detail.len());
        assert_eq!(tool.tool.as_ref().unwrap().command.as_deref(), Some(command.as_str()));
    }
}

#[test]
fn update_first_success_keeps_equal_chunks_and_status_updates_do_not_erase_output() {
    let (chats, live, _, _) = setup(Some("session"));
    apply(&live, meta("exec-resumed", "terminal_output_delta", "same\n"));
    apply(&live, meta("exec-resumed", "terminal_output_delta", "same\n"));
    let completion = json!({"sessionUpdate":"tool_call_update", "toolCallId":"exec-resumed",
        "status":"completed", "_meta":{"terminal_exit":{
            "terminal_id":"exec-resumed", "exit_code":0, "signal":null}}});
    apply(&live, completion.clone());
    let before = chats.detail("runtime-1", "tool-exec-resumed").unwrap();
    apply(&live, completion);
    apply(
        &live,
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"exec-resumed",
        "status":"completed", "content":[{"type":"terminal", "terminalId":"exec-resumed"}]}),
    );
    assert_eq!(chats.detail("runtime-1", "tool-exec-resumed").unwrap(), before);
    assert!(before.starts_with("same\nsame\n"), "equal chunks are separate emitted output");
    let exit: Value = serde_json::from_str(before.lines().last().unwrap()).unwrap();
    assert_eq!(exit["exit_code"], 0);
    assert_eq!(live.snapshot().entries[0].status, "completed");
}

#[test]
fn unknown_exit_stays_unknown_and_terminal_output_uses_the_recorded_tool_identity() {
    let (chats, live, _, _) = setup(Some("session"));
    apply(&live, meta("one", "terminal_output_delta", "first\n"));
    apply(&live, meta("two", "terminal_output", "second\n"));
    apply(
        &live,
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"one",
        "_meta":{"terminal_output_delta":{"terminal_id":"two", "data":"foreign"}}}),
    );
    apply(
        &live,
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"one",
        "status":"failed", "_meta":{"terminal_exit":{
            "terminal_id":"one", "exit_code":null, "signal":null}}}),
    );
    let first = chats.detail("runtime-1", "tool-one").unwrap();
    assert!(first.starts_with("first\n"));
    assert!(!first.contains("foreign"));
    assert_eq!(chats.detail("runtime-1", "tool-two").unwrap(), "second\n");
    let exit: Value = serde_json::from_str(first.lines().last().unwrap()).unwrap();
    assert!(exit["exit_code"].is_null());
    let (other_chats, other, _, _) = setup(Some("other-session"));
    apply(&other, meta("one", "terminal_output_delta", "other runtime"));
    assert_eq!(other_chats.detail("runtime-1", "tool-one").unwrap(), "other runtime");
    assert_eq!(chats.detail("runtime-1", "tool-one").unwrap(), first);
}

#[test]
fn terminal_details_are_lazy_bounded_and_old_output_does_not_change_reply_stage() {
    let (chats, live, _, _) = setup(Some("session"));
    live.edit(|state| state.view.phase = ChatPhase::Running);
    let output = "first\n".to_owned() + &"middle\n".repeat(2000) + "last\n";
    apply(&live, meta("large", "terminal_output_delta", &output));
    apply(
        &live,
        json!({"sessionUpdate":"agent_message_chunk", "messageId":"answer",
        "content":{"type":"text", "text":"Current answer"}}),
    );
    apply(&live, meta("large", "terminal_output_delta", "late\n"));
    let view = live.snapshot();
    let tool = &view.entries[0];
    assert!(tool.text.chars().count() <= 2000);
    assert!(!tool.text.contains("first\n"));
    assert!(tool.text.ends_with("last\nlate\n"));
    let detail = chats.detail("runtime-1", &tool.id).unwrap();
    assert!(detail.starts_with("first\n"));
    assert!(tool.detail_bytes as usize > tool.text.len());
    assert_eq!(view.entries[1].reply_stage, None::<ChatReplyStage>);
    let before = detail.clone();
    let error = live
        .edit(|state| {
            state.bytes = super::state::MEMORY_LIMIT - 1;
            state.update(&meta("large", "terminal_output_delta", "too large"))
        })
        .unwrap_err();
    assert!(error.to_string().contains("memory limit"));
    assert_eq!(chats.detail("runtime-1", &tool.id).unwrap(), before);
}

#[test]
fn terminal_json_is_marked_as_plain_text_and_never_as_file_changes() {
    let (chats, live, _, _) = setup(Some("session"));
    let stdout = r#"[{"content":{"text":"visible"},"other":"preserve"},{"type":"diff","path":"/qa/not-written","oldText":"old","newText":"new"}]"#;
    apply(&live, meta("json", "terminal_output_delta", stdout));
    let view = live.snapshot();
    let tool = &view.entries[0];
    assert_eq!(chats.detail("runtime-1", &tool.id).unwrap(), stdout);
    let value = serde_json::to_value(tool).unwrap();
    assert_eq!(
        value["detail_format"], "text",
        "terminal stdout must not be inferred as ACP blocks (docs/agent-format-drift.md)"
    );
    assert_eq!(tool.has_file_diff, Some(false));
    apply(
        &live,
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"actual-diff", "status":"completed",
            "content":[{"type":"diff", "path":"/qa/changed", "oldText":"old", "newText":"new"}]}),
    );
    let view = live.snapshot();
    let structured = &view.entries[1];
    assert!(serde_json::to_value(structured).unwrap().get("detail_format").is_none());
    assert_eq!(structured.has_file_diff, Some(true));
}

#[test]
fn terminal_boundaries_and_exit_changes_preserve_status_only_versions() {
    let (chats, live, _, _) = setup(Some("session"));
    let mut previous = None;
    for (data, truncated, count) in
        [("界".repeat(1999), false, 1999), ("🌿".into(), false, 2000), ("\r\n".into(), true, 2000)]
    {
        apply(&live, meta("bound", "terminal_output_delta", &data));
        let entry = live.snapshot().entries.remove(0);
        assert_eq!(entry.preview_truncated, Some(truncated));
        assert_eq!(entry.text.chars().count(), count);
        assert_ne!(entry.detail_revision, previous);
        previous = entry.detail_revision;
        apply(
            &live,
            json!({"sessionUpdate":"tool_call_update", "toolCallId":"bound", "status":"in_progress"}),
        );
        assert_eq!(live.snapshot().entries[0].detail_revision, previous);
        assert_eq!(live.snapshot().entries[0].preview_truncated, Some(truncated));
    }
    for code in [0, 9] {
        let exit = json!({"sessionUpdate":"tool_call_update", "toolCallId":"bound", "_meta":{"terminal_exit":{"terminal_id":"bound", "exit_code":code, "signal":null}}});
        apply(&live, exit.clone());
        let entry = live.snapshot().entries.remove(0);
        assert_ne!(entry.detail_revision, previous);
        previous = entry.detail_revision;
        apply(&live, exit);
        assert_eq!(live.snapshot().entries[0].detail_revision, previous);
    }
    assert_eq!(
        chats.detail("runtime-1", "tool-bound").unwrap(),
        "界".repeat(1999) + "🌿\r\n\n\n{\"exit_code\":9,\"signal\":null}"
    );
}

#[test]
fn first_terminal_ownership_preserves_an_identical_literal_detail_version() {
    for text in ["", "same\r\n🌿"] {
        let (chats, live, _, _) = setup(Some("session"));
        live.edit(|state| state.view.phase = ChatPhase::Running);
        apply(
            &live,
            json!({"sessionUpdate":"tool_call", "toolCallId":"same", "title":"Run command",
            "kind":"execute", "status":"in_progress", "rawInput":{"command":"printf ''"}}),
        );
        apply(&live, json!({"sessionUpdate":"tool_call_update", "toolCallId":"same", "rawOutput":text}));
        let before = live.snapshot().entries.remove(0);
        assert!(before.detail_revision.is_some());
        let mut terminal = json!({"sessionUpdate":"tool_call_update", "toolCallId":"same",
            "content":[{"type":"terminal", "terminalId":"same"}],
            "_meta":{"terminal_info":{"terminal_id":"same", "cwd":"/example"}}});
        if !text.is_empty() {
            terminal["_meta"]["terminal_output_delta"] = json!({"terminal_id":"same", "data":text});
        }
        apply(&live, terminal);
        let after = live.snapshot().entries.remove(0);
        assert_eq!(
            after.detail_revision, before.detail_revision,
            "ownership alone does not change readable detail"
        );
        assert_eq!(after.text, text);
        assert_eq!(after.detail_format, before.detail_format);
        assert_eq!(after.tool, before.tool);
        assert_eq!(
            chats.detail_versioned("runtime-1", &after.id, before.detail_revision.as_deref()).unwrap().raw,
            text
        );
        apply(&live, meta("same", "terminal_output_delta", "new output"));
        let changed = live.snapshot().entries.remove(0);
        assert_ne!(changed.detail_revision, after.detail_revision);
        assert_eq!(
            chats.detail_versioned("runtime-1", &changed.id, changed.detail_revision.as_deref()).unwrap().raw,
            text.to_owned() + "new output"
        );
    }
}

#[test]
fn first_terminal_ownership_changes_version_when_only_the_format_changes() {
    let (chats, live, _, _) = setup(Some("session"));
    live.edit(|state| state.view.phase = ChatPhase::Running);
    apply(
        &live,
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"format", "rawOutput":{"kind":"structured"}}),
    );
    let before = live.snapshot().entries.remove(0);
    let body = "{\n  \"kind\": \"structured\"\n}";
    assert_eq!(before.detail_format, None);
    assert_eq!(
        chats.detail_versioned("runtime-1", &before.id, before.detail_revision.as_deref()).unwrap().raw,
        body
    );
    apply(&live, meta("format", "terminal_output_delta", body));
    let after = live.snapshot().entries.remove(0);
    assert_eq!(after.detail_format, Some(catch_domain::ChatDetailFormat::Text));
    assert_ne!(after.detail_revision, before.detail_revision);
    assert_eq!(
        chats.detail_versioned("runtime-1", &after.id, after.detail_revision.as_deref()).unwrap().raw,
        body
    );
}

#[test]
fn terminal_preview_projects_stdout_without_discarding_diagnostic_exit() {
    let (chats, live, _, _) = setup(Some("session"));
    let stdout = "A\nB\n🌿\r\n{\"exit_code\":7,\"signal\":null}";
    apply(&live, meta("projection", "terminal_output_delta", stdout));
    apply(
        &live,
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"projection",
        "status":"failed", "_meta":{"terminal_exit":{
            "terminal_id":"projection", "exit_code":7, "signal":null}}}),
    );
    let tool = live.snapshot().entries.remove(0);
    assert_eq!(tool.text, stdout, "preview contains actual stdout only");
    let facts = serde_json::to_value(&tool).unwrap();
    assert_eq!(facts["terminal"]["output_utf16"], stdout.encode_utf16().count());
    assert_eq!(facts["terminal"]["exit_code"], 7);
    assert_eq!(
        chats.detail("runtime-1", &tool.id).unwrap(),
        format!("{stdout}\n\n{{\"exit_code\":7,\"signal\":null}}")
    );
}

#[test]
fn identical_raw_terminal_body_with_new_output_boundary_changes_version() {
    let (chats, live, _, _) = setup(Some("session"));
    let raw = "A\nB\n\n\n{\"exit_code\":7,\"signal\":null}";
    apply(&live, json!({"sessionUpdate":"tool_call_update", "toolCallId":"same-raw", "rawOutput":raw}));
    let before = live.snapshot().entries.remove(0);
    apply(
        &live,
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"same-raw",
        "_meta":{"terminal_output_delta":{"terminal_id":"same-raw", "data":"A\nB\n"},
        "terminal_exit":{"terminal_id":"same-raw", "exit_code":7, "signal":null}}}),
    );
    let after = live.snapshot().entries.remove(0);
    assert_eq!(chats.detail("runtime-1", &after.id).unwrap(), raw);
    assert_ne!(after.detail_revision, before.detail_revision, "projection identity changed");
}

#[test]
fn ownership_budget_failure_retains_the_original_body_format_facts_and_version() {
    let (chats, live, _, _) = setup(Some("session"));
    apply(&live, json!({"sessionUpdate":"tool_call_update", "toolCallId":"budget", "rawOutput":"old"}));
    let before = live.snapshot().entries.remove(0);
    // A legal first terminal update can exceed the remaining budget after ownership bookkeeping.
    let error = live
        .edit(|state| {
            state.bytes = super::state::MEMORY_LIMIT - 300;
            state.update(&meta("budget", "terminal_output_delta", &"x".repeat(600)))
        })
        .unwrap_err();
    assert!(error.to_string().contains("memory limit"));
    assert_eq!(
        chats.detail_versioned("runtime-1", &before.id, before.detail_revision.as_deref()).unwrap().raw,
        "old"
    );
    let state = live.state.lock().unwrap();
    let retained = &state.details[&before.id];
    assert_eq!(retained.format, before.detail_format);
    assert_eq!(retained.terminal, before.terminal);
    assert!(!state.terminal_output.contains_key(&before.id));
}

#[test]
fn unknown_exit_shapes_preserve_diagnostics_and_never_guess_a_success() {
    let (chats, live, _, _) = setup(Some("session"));
    apply(&live, meta("unknown", "terminal_output_delta", "actual\r\n"));
    apply(
        &live,
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"unknown", "_meta":{
        "terminal_exit":{"terminal_id":"unknown", "exit_code":"future", "signal":{}, "extra":"keep"}}}),
    );
    let entry = live.snapshot().entries.remove(0);
    assert_eq!(entry.text, "actual\r\n");
    assert_eq!(entry.terminal.as_ref().unwrap().exit_code, None);
    assert_eq!(entry.terminal.as_ref().unwrap().signal, None);
    let detail =
        chats.detail_versioned("runtime-1", &entry.id, entry.detail_revision.as_deref()).unwrap().raw;
    let raw: Value = serde_json::from_str(detail.lines().last().unwrap()).unwrap();
    assert_eq!(raw, json!({"terminal_id":"unknown", "exit_code":"future", "signal":{}, "extra":"keep"}));

    // Individually valid fields inside an unknown shape stay diagnostics, not a zero exit or a signal.
    for exit in [
        json!({"terminal_id":"unknown", "exit_code":0, "signal":null, "extension":{}}),
        json!({"terminal_id":"unknown", "exit_code":0}),
        json!({"terminal_id":"unknown", "signal":"TERM"}),
    ] {
        apply(
            &live,
            json!({"sessionUpdate":"tool_call_update", "toolCallId":"unknown", "_meta":{"terminal_exit":exit}}),
        );
        let entry = live.snapshot().entries.remove(0);
        assert_eq!(entry.terminal.as_ref().unwrap().exit_code, None, "{exit}");
        assert_eq!(entry.terminal.as_ref().unwrap().signal, None, "{exit}");
        let detail =
            chats.detail_versioned("runtime-1", &entry.id, entry.detail_revision.as_deref()).unwrap().raw;
        assert_eq!(serde_json::from_str::<Value>(detail.lines().last().unwrap()).unwrap(), exit);
    }
}

#[test]
fn terminal_projection_packets_cross_the_real_sdk_state_and_changes_boundary() {
    let (chats, live, _, _) = setup(Some("session"));
    live.edit(|state| state.view.phase = ChatPhase::Running);
    let mut frames = Vec::new();
    for update in [
        meta("projection", "terminal_output_delta", "A\nB\n"),
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"projection", "status":"failed", "_meta":{
            "terminal_exit":{"terminal_id":"projection", "exit_code":7, "signal":null}}}),
        meta("projection", "terminal_output_delta", "🌿\r\n{\"exit_code\":7,\"signal\":null}"),
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"projection", "_meta":{
            "terminal_exit":{"terminal_id":"projection", "exit_code":null, "signal":"TERM"}}}),
    ] {
        apply(&live, update);
        frames.push(live.changes(frames.last().map(|frame: &catch_domain::ChatDelta| frame.cursor)));
    }
    let entry = live.snapshot().entries.remove(0);
    assert_eq!(entry.text, "A\nB\n🌿\r\n{\"exit_code\":7,\"signal\":null}");
    assert_eq!(entry.terminal.as_ref().unwrap().signal.as_deref(), Some("TERM"));
    assert_eq!(
        chats.detail("runtime-1", &entry.id).unwrap(),
        "A\nB\n🌿\r\n{\"exit_code\":7,\"signal\":null}\n\n{\"exit_code\":null,\"signal\":\"TERM\"}"
    );
    let actual = serde_json::to_value(frames).unwrap();
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("src/tests/data/terminal-projection-deltas.json");
    if std::env::var_os("UPDATE_TERMINAL_PROJECTION_BRIDGE").is_some() {
        std::fs::write(&path, serde_json::to_string_pretty(&actual).unwrap() + "\n").unwrap();
    }
    let expected: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    assert_eq!(actual, expected, "UI projection packets stay the actual SDK reducer output");
}

#[test]
fn equivalent_terminal_ownership_packets_keep_the_existing_detail_identity() {
    let (_, live, _, _) = setup(Some("session"));
    live.edit(|state| state.view.phase = ChatPhase::Running);
    apply(
        &live,
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"ownership", "status":"failed", "rawOutput":"Foo"}),
    );
    let first = live.changes(None);
    apply(&live, meta("ownership", "terminal_output_delta", "Foo"));
    let second = live.changes(Some(first.cursor));
    let after = live.snapshot().entries.remove(0);
    assert_eq!(first.snapshot.entries[0].detail_revision, after.detail_revision);
    let actual = serde_json::to_value([first, second]).unwrap();
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("src/tests/data/terminal-ownership-deltas.json");
    if std::env::var_os("UPDATE_TERMINAL_PROJECTION_BRIDGE").is_some() {
        std::fs::write(&path, serde_json::to_string_pretty(&actual).unwrap() + "\n").unwrap();
    }
    let expected: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    assert_eq!(actual, expected);
}

#[test]
fn retained_and_displayed_terminal_signal_facts_are_admitted_together() {
    let (chats, live, _, _) = setup(Some("session"));
    apply(&live, meta("signal-budget", "terminal_output_delta", "stdout"));
    let before = live.snapshot().entries.remove(0);
    let signal = "S".repeat(1024);
    let update = json!({"sessionUpdate":"tool_call_update", "toolCallId":"signal-budget", "_meta":{
        "terminal_exit":{"terminal_id":"signal-budget", "exit_code":null, "signal":signal}}});
    // Raw and retained signal alone fit, but both retained and visible facts must fit together.
    let remaining = 2084;
    live.edit(|state| state.bytes = super::state::MEMORY_LIMIT - remaining);
    let error = live.edit(|state| state.update(&update)).unwrap_err();
    assert!(error.to_string().contains("memory limit"));
    let state = live.state.lock().unwrap();
    assert_eq!(state.details[&before.id].terminal, before.terminal);
    assert_eq!(state.details[&before.id].revision, before.detail_revision);
    assert_eq!(state.bytes, super::state::MEMORY_LIMIT - remaining);
    drop(state);
    assert_eq!(
        chats.detail_versioned("runtime-1", &before.id, before.detail_revision.as_deref()).unwrap().raw,
        "stdout"
    );
    let footer = format!("\n\n{{\"exit_code\":null,\"signal\":\"{signal}\"}}");
    let required = footer.len() + signal.len() * 2;
    live.edit(|state| state.bytes = super::state::MEMORY_LIMIT - required);
    apply(&live, update);
    let after = live.snapshot().entries.remove(0);
    assert_eq!(live.state.lock().unwrap().bytes, super::state::MEMORY_LIMIT);
    assert_eq!(after.terminal.as_ref().unwrap().signal.as_deref(), Some(signal.as_str()));
    assert_ne!(after.detail_revision, before.detail_revision);
    assert_eq!(
        chats.detail_versioned("runtime-1", &after.id, after.detail_revision.as_deref()).unwrap().raw,
        "stdout".to_owned() + &footer
    );
    assert!(matches!(
        chats.detail_versioned("runtime-1", &before.id, before.detail_revision.as_deref()),
        Err(super::ChatError::DetailChanged)
    ));
}
