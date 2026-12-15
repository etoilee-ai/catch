//! Controlled packets cross the real SDK/reducer/delta path, then the UI consumes these exact frames.
use super::*;
use catch_domain::ChatDelta;

fn packet(live: &Live, value: &serde_json::Value) {
    let notification: SessionNotification =
        serde_json::from_value(json!({"sessionId":"session", "update":value})).unwrap();
    live.edit(|state| state.update(&serde_json::to_value(notification.update).unwrap())).unwrap();
}

fn frame(live: &Live, frames: &mut Vec<ChatDelta>) {
    frames.push(live.changes(frames.last().map(|frame| frame.cursor)));
}

#[test]
fn presentation_frames_match_the_shared_ui_regression_packets() {
    let (_, live, _, _) = setup(Some("session"));
    live.edit(|state| state.view.phase = ChatPhase::Running);
    let mut tools = Vec::new();
    packet(
        &live,
        &json!({"sessionUpdate":"tool_call", "toolCallId":"same", "title":"Run command",
        "status":"in_progress", "rawInput":{"command":"printf output"}}),
    );
    frame(&live, &mut tools);
    for prefix in ["A", "B"] {
        packet(
            &live,
            &json!({"sessionUpdate":"tool_call_update", "toolCallId":"same", "rawOutput":prefix.to_owned() + &"界".repeat(2000)}),
        );
        frame(&live, &mut tools);
        packet(
            &live,
            &json!({"sessionUpdate":"tool_call_update", "toolCallId":"same", "status":"in_progress"}),
        );
        frame(&live, &mut tools);
    }
    let (_, live, _, _) = setup(Some("session"));
    live.edit(|state| state.view.phase = ChatPhase::Running);
    let mut markdown = Vec::new();
    for chunk in [
        "**Ready** `",
        "inline",
        "`\r",
        "\n\r\n`",
        "``",
        "t",
        "s",
        "\r",
        "\n",
        "const label = '",
        "🌿",
        "';\r\n`",
        "``\r\n\r\n[escaped](https://example.test/a\\",
        "(b\\",
        ")) and note[^",
        "1].\r\n\r\n| Name | Value |\r\n| ---",
        " | --- |\r\n| alpha | 7 |\r\n\r\n[^1]: foot",
        "note body\r\n",
    ] {
        packet(
            &live,
            &json!({"sessionUpdate":"agent_message_chunk", "messageId":"answer", "content":{"type":"text", "text":chunk}}),
        );
        frame(&live, &mut markdown);
    }
    live.edit(|state| {
        state.mark_final_reply();
        state.view.phase = ChatPhase::Ready;
    });
    frame(&live, &mut markdown);
    let actual = json!({"tools":tools, "markdown":markdown});
    let path =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/tests/data/presentation-deltas.json");
    if std::env::var_os("UPDATE_PRESENTATION_BRIDGE").is_some() {
        std::fs::write(&path, serde_json::to_string(&actual).unwrap() + "\n").unwrap();
    }
    let expected: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(actual, expected, "the UI packets must remain the real reducer's output");
}
