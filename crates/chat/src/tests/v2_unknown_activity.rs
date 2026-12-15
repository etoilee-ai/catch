use super::{setup_with, until};
use crate::runtime;
use agent_client_protocol::{Agent, Channel, v2::schema::*};
use catch_domain::{ChatPhase, ChatRunEnd};
use serde_json::json;
use std::{sync::Arc, time::Duration};
use tokio::sync::Notify;

fn note(update: &serde_json::Value) -> UpdateSessionNotification {
    serde_json::from_value(json!({"sessionId": "s", "update": update})).expect("session update")
}

fn chunk(text: &str) -> serde_json::Value {
    json!({"sessionUpdate": "agent_message_chunk", "messageId": text, "content": {"type": "text", "text": text}})
}

/// Until the view can show indeterminate activity, `unknown` must not invent a turn
/// boundary: Ready stays Ready and a confirmed run keeps its identity through it.
#[tokio::test(flavor = "current_thread")]
async fn unknown_activity_alone_starts_ends_and_counts_no_turn() {
    let (chats, live, controls, changed) = setup_with(None, |c| c.with_runs(|_| true));
    live.lock().protocol_v2 = true;
    let (client, server) = Channel::duplex();
    let release = Arc::new(Notify::new());
    let finish = release.clone();
    let poke = Arc::new(Notify::new());
    let later = poke.clone();
    let agent = Agent
        .v2()
        .on_receive_request(
            async |r: InitializeRequest, responder, _| responder.respond(super::v2::initialize(r)),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async |_: NewSessionRequest, responder, _| responder.respond(NewSessionResponse::new("s")),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async move |_: PromptRequest, responder, cx| {
                let (release, poke, work) = (finish.clone(), later.clone(), cx.clone());
                cx.spawn(async move {
                    responder.respond(PromptResponse::new("native-input"))?;
                    for update in [
                        json!({"sessionUpdate": "state_update", "state": "running"}),
                        json!({"sessionUpdate": "state_update", "state": "unknown"}),
                        json!({"sessionUpdate": "state_update", "state": "running"}),
                        json!({"sessionUpdate": "state_update", "state": "unknown"}),
                        chunk("work"),
                    ] {
                        work.send_notification(note(&update))?;
                    }
                    release.notified().await;
                    work.send_notification(note(
                        &json!({"sessionUpdate": "state_update", "state": "idle", "stopReason": "end_turn"}),
                    ))?;
                    poke.notified().await;
                    work.send_notification(note(
                        &json!({"sessionUpdate": "state_update", "state": "unknown"}),
                    ))?;
                    work.send_notification(note(&chunk("after")))?;
                    Ok(())
                })
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_to(server);
    let ui = async {
        until(&live, &changed, |v| v.phase == ChatPhase::Ready).await;
        chats.prompt("runtime-1", "request").unwrap();
        let working = until(&live, &changed, |v| v.entries.iter().any(|e| e.text == "work")).await;
        assert_eq!((working.phase, working.turn), (ChatPhase::Running, 1));
        assert_eq!(chats.seen_runs().len(), 1);
        assert_eq!(chats.seen_runs()[0].end, None);
        release.notify_one();
        until(&live, &changed, |v| v.phase == ChatPhase::Ready).await;
        poke.notify_one();
        let after = until(&live, &changed, |v| v.entries.iter().any(|e| e.text == "after")).await;
        assert_eq!((after.phase, after.turn), (ChatPhase::Ready, 1));
        assert_eq!(after.stop_reason.as_deref(), Some("EndTurn"));
        let runs = chats.seen_runs();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].end, Some(ChatRunEnd::Completed));
        chats.close("runtime-1").unwrap();
    };
    let (a, b, ()) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(runtime::run(client, live.clone(), controls), agent, ui)
    })
    .await
    .unwrap();
    a.unwrap();
    b.unwrap();
}
