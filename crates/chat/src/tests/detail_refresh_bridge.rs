//! Generated large bodies stay out of fixtures; these small deltas are the real reducer's output.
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

fn status(live: &Live, frames: &mut Vec<ChatDelta>) {
    packet(live, &json!({"sessionUpdate":"tool_call_update", "toolCallId":"large", "status":"completed"}));
    frame(live, frames);
}

fn ready(live: &Live, frames: &mut Vec<ChatDelta>) {
    live.edit(|state| state.view.phase = ChatPhase::Ready);
    frame(live, frames);
}

fn footer(live: &Live, frames: &mut Vec<ChatDelta>) {
    packet(
        live,
        &json!({"sessionUpdate":"tool_call_update", "toolCallId":"large",
        "_meta":{"terminal_exit":{"terminal_id":"large", "exit_code":0,"signal":null}}}),
    );
    frame(live, frames);
}

#[test]
fn large_detail_refresh_packets_cross_the_sdk_state_and_changes() {
    let chunk = "d".repeat(10 * 1024) + "🌿\r\n";
    let mut scenarios = serde_json::Map::new();
    for order in [
        "status-delta-phase",
        "delta-status-phase",
        "delta-phase-status",
        "phase-delta-status",
        "phase-large-delta-status",
    ] {
        let baseline = "L".repeat(if order.contains("large") { 60 } else { 10 } * 1024 * 1024) + "\r\n🌿BASE";
        let (chats, live, _, _) = setup(Some("session"));
        live.edit(|state| state.view.phase = ChatPhase::Running);
        packet(
            &live,
            &json!({"sessionUpdate":"tool_call", "toolCallId":"large", "title":"Run command",
            "status":"in_progress", "rawInput":{"command":"printf output"},
            "_meta":{"terminal_output":{"terminal_id":"large","data":baseline}}}),
        );
        let mut frames = Vec::new();
        frame(&live, &mut frames);
        if order == "status-delta-phase" {
            status(&live, &mut frames);
        }
        if order.starts_with("phase-") {
            ready(&live, &mut frames);
        }
        let mut expected = baseline.clone();
        for index in 0..100 {
            packet(
                &live,
                &json!({"sessionUpdate":"tool_call_update", "toolCallId":"large",
                "_meta":{"terminal_output_delta":{"terminal_id":"large","data":chunk}}}),
            );
            expected.push_str(&chunk);
            frame(&live, &mut frames);
            if [0, 49, 99].contains(&index) {
                let entry = live.snapshot().entries.remove(0);
                let body = chats
                    .detail_versioned("runtime-1", &entry.id, entry.detail_revision.as_deref())
                    .unwrap()
                    .raw;
                assert!(body == expected, "checkpoint body differs at {order}/{index}");
                assert_eq!(entry.detail_format, Some(catch_domain::ChatDetailFormat::Text));
            }
        }
        if order == "delta-status-phase" {
            status(&live, &mut frames);
        }
        if order == "delta-phase-status" {
            ready(&live, &mut frames);
        }
        footer(&live, &mut frames);
        if matches!(order, "status-delta-phase" | "delta-status-phase") {
            ready(&live, &mut frames);
        } else {
            status(&live, &mut frames);
        }
        let entry = live.snapshot().entries.remove(0);
        expected.push_str("\n\n{\"exit_code\":0,\"signal\":null}");
        assert!(
            chats.detail_versioned("runtime-1", &entry.id, entry.detail_revision.as_deref()).unwrap().raw
                == expected
        );
        scenarios.insert(order.to_owned(), serde_json::to_value(frames).unwrap());
    }
    let actual = json!({"scenarios":scenarios});
    let path =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/tests/data/detail-refresh-deltas.json");
    if std::env::var_os("UPDATE_DETAIL_REFRESH_BRIDGE").is_some() {
        std::fs::write(&path, serde_json::to_string(&actual).unwrap() + "\n").unwrap();
    }
    let expected: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert!(actual == expected, "UI detail refresh packets must remain the real reducer's output");
}
