use super::{setup_with, until};
use crate::runtime;
use agent_client_protocol::{Agent, Channel, v2::schema::*};
use catch_domain::ChatPhase;
use serde_json::json;
use std::{sync::Arc, time::Duration};
use tokio::sync::Notify;

#[tokio::test(flavor = "current_thread")]
async fn cancellation_before_insertion_needs_no_foreground_cycle() {
    let (chats, live, controls, changed) = setup_with(None, |c| c.with_runs(|_| true));
    live.lock().protocol_v2 = true;
    let (client, server) = Channel::duplex();
    let arrived = Arc::new(Notify::new());
    let received = arrived.clone();
    let cancelled = Arc::new(Notify::new());
    let wait = cancelled.clone();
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
                arrived.notify_one();
                let signal = wait.clone();
                cx.spawn(async move {
                    signal.notified().await;
                    responder.respond_with_error(agent_client_protocol::Error::new(
                        agent_client_protocol::ErrorCode::REQUEST_CANCELLED,
                        "cancelled before insertion",
                    ))
                })
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_notification(
            async move |_: CancelSessionNotification, _| {
                cancelled.notify_one();
                Ok(())
            },
            agent_client_protocol::on_receive_notification!(),
        )
        .connect_to(server);
    let ui = async {
        until(&live, &changed, |v| v.phase == ChatPhase::Ready).await;
        chats.prompt("runtime-1", "request").unwrap();
        received.notified().await;
        chats.cancel("runtime-1").unwrap();
        until(&live, &changed, |v| v.phase == ChatPhase::Ready).await;
        assert_eq!(chats.seen_runs()[0].end, Some(catch_domain::ChatRunEnd::Stopped));
        chats.close("runtime-1").unwrap();
    };
    let (a, b, ()) = tokio::time::timeout(Duration::from_secs(2), async {
        tokio::join!(runtime::run(client, live.clone(), controls), agent, ui)
    })
    .await
    .unwrap();
    a.unwrap();
    b.unwrap();
}

#[tokio::test(flavor = "current_thread")]
async fn rejected_prompt_records_a_failed_run_instead_of_an_interruption() {
    let (chats, live, controls, changed) = setup_with(None, |c| c.with_runs(|_| true));
    live.lock().protocol_v2 = true;
    let (client, server) = Channel::duplex();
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
            async |_: PromptRequest, responder, _| {
                responder.respond_with_error(agent_client_protocol::Error::invalid_params())
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_to(server);
    let ui = async {
        until(&live, &changed, |v| v.phase == ChatPhase::Ready).await;
        chats.prompt("runtime-1", "request").unwrap();
        until(&live, &changed, |v| v.phase == ChatPhase::Failed).await;
        let run = chats.seen_runs().pop().unwrap();
        assert!(matches!(run.end, Some(catch_domain::ChatRunEnd::Failed { .. })), "{:?}", run.end);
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
async fn resumed_work_waits_for_explicit_permission_and_form_and_can_be_cancelled_without_a_new_prompt() {
    let (chats, live, controls, changed) = setup_with(Some("s"), |c| c);
    live.lock().protocol_v2 = true;
    let (client, server) = Channel::duplex();
    let cancel = Arc::new(Notify::new());
    let wait = cancel.clone();
    let agent = Agent.v2()
        .on_receive_request(async |r: InitializeRequest, responder, _| responder.respond(super::v2::initialize(r)), agent_client_protocol::on_receive_request!())
        .on_receive_request(async move |r: ResumeSessionRequest, responder, cx| {
            assert!(matches!(r.replay_from,Some(ReplayFrom::Start(_))));
            cx.send_notification(serde_json::from_value::<UpdateSessionNotification>(json!({"sessionId":"s","update":{"sessionUpdate":"agent_message","messageId":"history","content":[{"type":"text","text":"recorded"}]}}))?)?;
            cx.send_notification(UpdateSessionNotification::new("s", SessionUpdate::ReplayComplete(ReplayComplete::new())))?;
            cx.send_notification(serde_json::from_value::<UpdateSessionNotification>(json!({"sessionId":"s","update":{"sessionUpdate":"state_update","state":"running"}}))?)?;
            responder.respond(ResumeSessionResponse::new())?;
            let work = cx.clone();
            let cancelled = wait.clone();
            cx.spawn(async move {
                let permission: RequestPermissionRequest = serde_json::from_value(json!({"sessionId":"s","title":"Write report","options":[{"optionId":"once","name":"Allow once","kind":"allow_once"}]}))?;
                let response = work.send_request(permission).block_task().await?;
                assert!(matches!(response.outcome, RequestPermissionOutcome::Selected(_)));
                let form: CreateElicitationRequest = serde_json::from_value(json!({"mode":"form","sessionId":"s","message":"Choose","requestedSchema":{"type":"object","properties":{"choice":{"type":"string","enum":["A","B"]}},"required":["choice"]}}))?;
                let response = work.send_request(form).block_task().await?;
                assert_eq!(serde_json::to_value(response)?["content"]["choice"],"B");
                work.send_notification(serde_json::from_value::<UpdateSessionNotification>(json!({"sessionId":"s","update":{"sessionUpdate":"agent_message_chunk","messageId":"answer","content":{"type":"text","text":"working"}}}))?)?;
                cancelled.notified().await;
                work.send_notification(serde_json::from_value::<UpdateSessionNotification>(json!({"sessionId":"s","update":{"sessionUpdate":"state_update","state":"idle","stopReason":"cancelled"}}))?)?;
                Ok(())
            })
        },agent_client_protocol::on_receive_request!())
        .on_receive_notification(async move |r: CancelSessionNotification,_| {
            assert_eq!(r.session_id.to_string(),"s");cancel.notify_one();Ok(())
        },agent_client_protocol::on_receive_notification!()).connect_to(server);
    let ui = async {
        let permission = until(&live, &changed, |v| !v.requests.is_empty()).await;
        assert_eq!(permission.phase, ChatPhase::Running);
        assert_eq!(permission.entries[0].text, "recorded");
        assert_eq!(permission.requests[0].title, "Write report");
        let id = &permission.requests[0].id;
        assert!(
            chats
                .respond("runtime-1", id, r#"{"outcome":{"outcome":"selected","optionId":"invented"}}"#)
                .is_err()
        );
        chats.respond("runtime-1", id, r#"{"outcome":{"outcome":"selected","optionId":"once"}}"#).unwrap();
        let form = until(&live, &changed, |v| v.requests.iter().any(|r| r.kind == "form")).await;
        let id = &form.requests[0].id;
        assert!(chats.respond("runtime-1", id, r#"{"action":"accept","content":{"choice":"C"}}"#).is_err());
        chats.respond("runtime-1", id, r#"{"action":"accept","content":{"choice":"B"}}"#).unwrap();
        until(&live, &changed, |v| v.entries.iter().any(|e| e.text == "working")).await;
        chats.cancel("runtime-1").unwrap();
        until(&live, &changed, |v| v.phase == ChatPhase::Ready).await;
        assert_eq!(live.lock().view.stop_reason.as_deref(), Some("Cancelled"));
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
async fn submitted_handoff_waiting_to_connect_is_not_interrupted_without_consent() {
    let (chats, live, controls, changed) = setup_with(None, |c| c);
    live.edit(|state| {
        state.protocol_v2 = true;
        state.initial_prompt = Some("submitted handoff".into());
    });
    let opening = Arc::new(Notify::new());
    let opened = opening.clone();
    let release = Arc::new(Notify::new());
    let proceed = release.clone();
    let (client, server) = Channel::duplex();
    let agent = Agent
        .v2()
        .on_receive_request(
            async |r: InitializeRequest, responder, _| responder.respond(super::v2::initialize(r)),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async move |_: NewSessionRequest, responder, cx| {
                opened.notify_one();
                let proceed = proceed.clone();
                cx.spawn(async move {
                    proceed.notified().await;
                    responder.respond(NewSessionResponse::new("handoff"))
                })
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async |r: PromptRequest, responder, cx| {
                assert_eq!(serde_json::to_value(&r).unwrap()["prompt"][0]["text"], "submitted handoff");
                cx.send_notification(UpdateSessionNotification::new(
                    r.session_id.clone(),
                    SessionUpdate::StateUpdate(StateUpdate::Running(RunningStateUpdate::new())),
                ))?;
                responder.respond(PromptResponse::new("submitted-input"))?;
                cx.send_notification(UpdateSessionNotification::new(
                    r.session_id,
                    SessionUpdate::StateUpdate(StateUpdate::Idle(
                        IdleStateUpdate::new().stop_reason(StopReason::EndTurn),
                    )),
                ))
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_to(server);
    let ui = async {
        opening.notified().await;
        assert_eq!(live.snapshot().phase, ChatPhase::Connecting);
        assert_eq!(chats.request_update_shutdown(false).err(), Some(1));
        release.notify_one();
        let completed = until(&live, &changed, |view| view.phase == ChatPhase::Ready).await;
        assert_eq!(completed.turn, 1);
        assert_eq!(chats.interrupted_by_quit(), 0);
        chats.close("runtime-1").unwrap();
    };
    let (client, agent, ()) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(runtime::run(client, live.clone(), controls), agent, ui)
    })
    .await
    .unwrap();
    client.unwrap();
    agent.unwrap();
}
