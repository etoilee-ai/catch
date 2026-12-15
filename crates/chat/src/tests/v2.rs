use super::{setup_with, until};
use crate::runtime;
use agent_client_protocol::schema::ProtocolVersion;
use agent_client_protocol::v2::schema::*;
use agent_client_protocol::{Agent, Channel};
use catch_domain::{ChatPhase, ChatReplyStage, InputDelivery};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::Notify;

pub(super) fn initialize(_: InitializeRequest) -> InitializeResponse {
    InitializeResponse::new(ProtocolVersion::V2, Implementation::new("test-agent", "1"))
        .capabilities(AgentCapabilities::new().session(SessionCapabilities::new()))
}

#[tokio::test(flavor = "current_thread")]
async fn insertion_acknowledgement_is_not_completion_and_foreign_idle_cannot_end_a_turn() {
    let receipts = Arc::new(Mutex::new(Vec::new()));
    let capture = receipts.clone();
    let (chats, live, controls, changed) =
        setup_with(None, move |c| c.with_input_receipts(move |r| capture.lock().unwrap().push(r)));
    live.lock().protocol_v2 = true;
    let release = Arc::new(Notify::new());
    let finish = release.clone();
    let (client, server) = Channel::duplex();
    let agent = Agent
        .v2()
        .on_receive_request(
            async |r: InitializeRequest, responder, _| responder.respond(initialize(r)),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async |_: NewSessionRequest, responder, _| responder.respond(NewSessionResponse::new("s")),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async move |r: PromptRequest, responder, cx| {
                assert!(r.idempotency_key.is_some());
                let release = finish.clone();
                let work = cx.clone();
                cx.spawn(async move {
                    responder.respond(PromptResponse::new("native-input"))?;
                    work.send_notification(UpdateSessionNotification::new(
                        r.session_id.clone(),
                        SessionUpdate::StateUpdate(StateUpdate::Running(RunningStateUpdate::new())),
                    ))?;
                    work.send_notification(UpdateSessionNotification::new(
                        "foreign",
                        SessionUpdate::StateUpdate(StateUpdate::Idle(
                            IdleStateUpdate::new().stop_reason(StopReason::EndTurn),
                        )),
                    ))?;
                    release.notified().await;
                    work.send_notification(UpdateSessionNotification::new(
                        r.session_id.clone(),
                        SessionUpdate::AgentMessageChunk(ContentChunk::new(
                            ContentBlock::Text(TextContent::new("done")),
                            "answer",
                        )),
                    ))?;
                    work.send_notification(UpdateSessionNotification::new(
                        r.session_id,
                        SessionUpdate::StateUpdate(StateUpdate::Idle(
                            IdleStateUpdate::new().stop_reason(StopReason::EndTurn),
                        )),
                    ))?;
                    Ok(())
                })
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_to(server);
    let ui = async {
        until(&live, &changed, |s| s.phase == ChatPhase::Ready).await;
        chats.prompt("runtime-1", "request").unwrap();
        let accepted = until(&live, &changed, |s| {
            s.entries.iter().any(|e| e.message_id.as_deref() == Some("native-input"))
        })
        .await;
        assert_eq!(accepted.phase, ChatPhase::Running);
        let list = receipts.lock().unwrap().clone();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].delivery, InputDelivery::Unconfirmed);
        assert_eq!(list[1].delivery, InputDelivery::Inserted);
        assert_eq!(list[0].submission_id, list[1].submission_id);
        release.notify_one();
        let done = until(&live, &changed, |s| s.phase == ChatPhase::Ready).await;
        assert_eq!(done.entries.last().unwrap().text, "done");
        assert_eq!(done.entries.last().unwrap().reply_stage, Some(ChatReplyStage::Final));
        assert_eq!(done.stop_reason.as_deref(), Some("EndTurn"));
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

#[tokio::test(flavor = "current_thread")]
async fn running_and_idle_before_the_rpc_ack_are_not_lost_when_watch_updates_coalesce() {
    let (chats, live, controls, changed) = setup_with(None, |c| c);
    live.lock().protocol_v2 = true;
    let (client, server) = Channel::duplex();
    let agent = Agent
        .v2()
        .on_receive_request(
            async |r: InitializeRequest, responder, _| responder.respond(initialize(r)),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async |_: NewSessionRequest, responder, _| responder.respond(NewSessionResponse::new("s")),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async |r: PromptRequest, responder, cx| {
                cx.send_notification(UpdateSessionNotification::new(
                    r.session_id.clone(),
                    SessionUpdate::StateUpdate(StateUpdate::Running(RunningStateUpdate::new())),
                ))?;
                cx.send_notification(UpdateSessionNotification::new(
                    r.session_id,
                    SessionUpdate::StateUpdate(StateUpdate::Idle(
                        IdleStateUpdate::new().stop_reason(StopReason::EndTurn),
                    )),
                ))?;
                responder.respond(PromptResponse::new("native-input"))
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_to(server);
    let ui = async {
        until(&live, &changed, |s| s.phase == ChatPhase::Ready).await;
        chats.prompt("runtime-1", "request").unwrap();
        until(&live, &changed, |s| s.phase == ChatPhase::Ready).await;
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
