use std::{sync::Arc, time::Duration};

use agent_client_protocol::{Agent, Channel, UntypedMessage, schema::ProtocolVersion, v1::schema::*};
use catch_domain::{ChatKind, ChatPhase, ChatReplyStage, ChatSnapshot};
use serde_json::json;
use tokio::sync::Notify;

use super::*;

mod agent_exit;
mod auth;
mod budget_admission;
mod content_contract;
mod detail_refresh_bridge;
mod input_receipts;
mod occupied;
mod panic;
mod presentation_bridge;
mod preview;
mod probe;
mod shutdown;
mod v2;
mod v2_errors;
mod v2_lifecycle;
mod v2_replay;
mod v2_resume_live;
mod v2_unknown_activity;

pub(super) fn setup(
    session_id: Option<&str>,
) -> (Chats, Arc<Live>, mpsc::UnboundedReceiver<Control>, Arc<Notify>) {
    setup_with(session_id, |chats| chats)
}

/// `setup`, with `build` adding to the chats before the connection opens.
pub(super) fn setup_with(
    session_id: Option<&str>,
    build: impl FnOnce(Chats) -> Chats,
) -> (Chats, Arc<Live>, mpsc::UnboundedReceiver<Control>, Arc<Notify>) {
    let changed = Arc::new(Notify::new());
    let wake = changed.clone();
    let chats = build(Chats::new(HostEnv::default(), PathBuf::new(), move || wake.notify_one()));
    let view = ChatSnapshot {
        runtime_id: "runtime-1".into(),
        agent: "claude-code".into(),
        session_id: session_id.map(str::to_owned),
        cwd: "/worktree/exact".into(),
        phase: ChatPhase::Connecting,
        turn: 0,
        can_steer: false,
        streaming_entry_id: None,
        entries: Vec::new(),
        history_notice: None,
        requests: Vec::new(),
        error: None,
        auth_required: false,
        stop_reason: None,
    };
    let live = Arc::new(chats.live(State::new(view)));
    let (control, receive) = mpsc::unbounded_channel();
    chats.slots.lock().expect("slots").insert("runtime-1".into(), Slot { live: live.clone(), control });
    (chats, live, receive, changed)
}

async fn until(live: &Live, changed: &Notify, test: impl Fn(&ChatSnapshot) -> bool) -> ChatSnapshot {
    loop {
        let snapshot = live.snapshot();
        if test(&snapshot) {
            return snapshot;
        }
        changed.notified().await;
    }
}

fn initialize(request: InitializeRequest) -> InitializeResponse {
    assert_eq!(request.protocol_version, ProtocolVersion::V1);
    assert_eq!(request.client_info.expect("client identity").name, "catch");
    assert!(request.client_capabilities.elicitation.and_then(|c| c.form).is_some());
    InitializeResponse::new(ProtocolVersion::V1)
        .agent_capabilities(AgentCapabilities::new().load_session(true))
}

#[tokio::test(flavor = "current_thread")]
async fn replay_precedes_ready_and_live_permission_round_trip_is_not_auto_approved() {
    let (chats, live, controls, changed) = setup(Some("source-session"));
    let (client, server) = Channel::duplex();
    let permission_seen = Arc::new(Notify::new());
    let seen = permission_seen.clone();
    let agent = Agent
        .v1()
        .on_receive_request(
            async |request: InitializeRequest, responder, _cx| responder.respond(initialize(request)),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async |request: LoadSessionRequest, responder, cx| {
                assert_eq!(request.session_id.to_string(), "source-session");
                assert_eq!(request.cwd, PathBuf::from("/worktree/exact"));
                cx.send_notification(SessionNotification::new(
                    request.session_id,
                    SessionUpdate::UserMessageChunk(ContentChunk::new(ContentBlock::Text(TextContent::new(
                        "history",
                    )))),
                ))?;
                responder.respond(LoadSessionResponse::new())
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async move |request: PromptRequest, responder, cx| {
                let work = cx.clone();
                let signal = seen.clone();
                cx.spawn(async move {
                    let cx = work;
                    let permission: RequestPermissionRequest = serde_json::from_value(json!({
                "sessionId":request.session_id,"toolCall":{"toolCallId":"write-1","title":"Write report"},
                "options":[{"optionId":"once","name":"Allow once","kind":"allow_once"}]}))?;
                    let response = cx.send_request(permission).block_task().await?;
                    assert!(matches!(response.outcome, RequestPermissionOutcome::Selected(_)));
                    signal.notify_one();
                    cx.send_notification(SessionNotification::new(
                        request.session_id,
                        SessionUpdate::AgentMessageChunk(ContentChunk::new(ContentBlock::Text(
                            TextContent::new("done"),
                        ))),
                    ))?;
                    responder.respond(PromptResponse::new(StopReason::EndTurn))
                })
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_to(server);
    let ui = async {
        let ready = until(&live, &changed, |s| s.phase == ChatPhase::Ready).await;
        assert_eq!(ready.entries[0].text, "history");
        chats.prompt("runtime-1", "continue").expect("send");
        assert_eq!(live.snapshot().entries[0].text, "history");
        assert_eq!(live.snapshot().entries[1].text, "continue");
        assert!(chats.prompt("runtime-1", "duplicate").is_err());
        let pending = until(&live, &changed, |s| !s.requests.is_empty()).await;
        let id = &pending.requests[0].id;
        assert!(
            chats
                .respond("runtime-1", id, r#"{"outcome":{"outcome":"selected","optionId":"invented"}}"#)
                .is_err()
        );
        chats
            .respond("runtime-1", id, r#"{"outcome":{"outcome":"selected","optionId":"once"}}"#)
            .expect("approve once");
        assert!(
            chats
                .respond("runtime-1", id, r#"{"outcome":{"outcome":"selected","optionId":"once"}}"#)
                .is_err()
        );
        permission_seen.notified().await;
        let finished = until(&live, &changed, |s| s.phase == ChatPhase::Ready).await;
        assert_eq!(finished.entries.last().expect("reply").text, "done");
        assert_eq!(finished.entries.last().unwrap().reply_stage, Some(ChatReplyStage::Final));
        assert_eq!(finished.turn, 1);
        chats.close("runtime-1").expect("close");
    };
    let (client, server, ()) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(
            async {
                let result = runtime::run(client, live.clone(), controls).await;
                assert!(result.is_ok(), "client: {result:?}");
                result
            },
            agent,
            ui
        )
    })
    .await
    .expect("protocol completes");
    client.expect("client");
    server.expect("agent");
}

#[tokio::test(flavor = "current_thread")]
async fn cancellation_retires_pending_approval_and_targets_the_loaded_session() {
    let (chats, live, controls, changed) = setup(None);
    let (client, server) = Channel::duplex();
    let cancelled = Arc::new(Notify::new());
    let wait_cancel = cancelled.clone();
    let agent = Agent
        .v1()
        .on_receive_request(
            async |request: InitializeRequest, responder, _cx| responder.respond(initialize(request)),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async |request: NewSessionRequest, responder, _cx| {
                assert_eq!(request.cwd, PathBuf::from("/worktree/exact"));
                responder.respond(NewSessionResponse::new("created-session"))
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_notification(
            async move |request: CancelNotification, _cx| {
                assert_eq!(request.session_id.to_string(), "created-session");
                cancelled.notify_one();
                Ok(())
            },
            agent_client_protocol::on_receive_notification!(),
        )
        .on_receive_request(
            async move |request: PromptRequest, responder, cx| {
                let work = cx.clone();
                let signal = wait_cancel.clone();
                cx.spawn(async move {
                    let cx = work;
                    cx.send_notification(serde_json::from_value::<SessionNotification>(json!({
                        "sessionId":request.session_id, "update":{"sessionUpdate":"agent_message_chunk",
                            "content":{"type":"text","text":"Work in progress"}}
                    }))?)?;
                    let permission: RequestPermissionRequest = serde_json::from_value(json!({
                "sessionId":request.session_id,"toolCall":{"toolCallId":"write","title":"Write"},
                "options":[{"optionId":"once","name":"Allow","kind":"allow_once"}]}))?;
                    let response = cx.send_request(permission).block_task().await?;
                    assert_eq!(response.outcome, RequestPermissionOutcome::Cancelled);
                    signal.notified().await;
                    responder.respond(PromptResponse::new(StopReason::Cancelled))
                })
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_to(server);
    let ui = async {
        until(&live, &changed, |s| s.phase == ChatPhase::Ready).await;
        chats.prompt("runtime-1", "write").expect("send");
        let pending = until(&live, &changed, |s| !s.requests.is_empty()).await;
        chats.cancel("runtime-1").expect("cancel");
        assert!(
            chats
                .respond(
                    "runtime-1",
                    &pending.requests[0].id,
                    r#"{"outcome":{"outcome":"selected","optionId":"once"}}"#
                )
                .is_err()
        );
        let finished = until(&live, &changed, |s| s.phase == ChatPhase::Ready).await;
        assert_eq!(finished.entries.last().unwrap().text, "Work in progress");
        assert_eq!(finished.entries.last().unwrap().reply_stage, None);
        let mut diagnostics = crate::process_diagnostics::Diagnostics::default();
        diagnostics.push(&live, b"captured before failure");
        diagnostics.fail(&live, ChatError::Message("connection ended after cancellation".into()));
        diagnostics.push(&live, b" and late stderr");
        assert_eq!(
            live.summary().error,
            Some(catch_domain::ChatFailure::Diagnostic {
                message: "connection ended after cancellation\ncaptured before failure and late stderr"
                    .into(),
            }),
            "a cancelled turn leaves the connection open for failure diagnostics (docs/adr/0006-native-chat.md)"
        );
        chats.close("runtime-1").expect("close");
    };
    let (client, server, ()) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(
            async {
                let result = runtime::run(client, live.clone(), controls).await;
                assert!(result.is_ok(), "client: {result:?}");
                result
            },
            agent,
            ui
        )
    })
    .await
    .expect("cancellation completes while a request is pending");
    client.expect("client");
    server.expect("agent");
}

#[test]
fn tool_updates_keep_the_id_and_preserve_failure_with_lazy_full_content() {
    let (_, live, _, _) = setup(None);
    let output = "middle\n".repeat(1000) + "last line";
    live.edit(|s| {
        s.update(&json!({"sessionUpdate":"tool_call", "toolCallId":"x", "title":"Bash", "status":"in_progress"})).expect("tool");
        s.update(&json!({"sessionUpdate":"tool_call_update", "toolCallId":"x", "status":"failed", "rawOutput":output})).expect("update");
    });
    let view = live.snapshot();
    assert_eq!(view.entries.len(), 1);
    assert_eq!(view.entries[0].kind, ChatKind::Tool);
    assert_eq!(view.entries[0].status, "failed");
    assert!(view.entries[0].text.ends_with("last line"));
    assert!(view.entries[0].detail_bytes as usize > view.entries[0].text.len());
    assert_eq!(view.entries[0].has_file_diff, Some(false));
    live.edit(|s| {
        s.update(&json!({
            "sessionUpdate":"tool_call_update", "toolCallId":"x", "status":"completed",
            "content":[{"type":"diff","path":"/worktree/exact/code","oldText":"same","newText":"same"}]
        }))
        .expect("unchanged file");
    });
    assert_eq!(live.snapshot().entries[0].has_file_diff, None);
    live.edit(|s| {
        s.update(&json!({
            "sessionUpdate":"tool_call_update", "toolCallId":"x", "status":"completed",
            "content":[{"type":"diff","path":"/worktree/exact/code","oldText":"old","newText":"a".repeat(4000)}]
        })).expect("record diff");
    });
    assert_eq!(live.snapshot().entries[0].has_file_diff, Some(true));
}

#[test]
fn opening_at_capacity_can_reclaim_the_oldest_failed_connection() {
    let (_, live, _, _) = setup(None);
    live.fail(ChatError::Message("Agent exited".into()));
    let mut slots = (1..=MAX_CONNECTIONS)
        .map(|id| {
            let (control, _) = mpsc::unbounded_channel();
            (id.to_string(), Slot { live: live.clone(), control })
        })
        .collect();
    assert!(check_slots(&slots, "codex", Some("new")).is_ok());
    reclaim_inactive_slot(&mut slots);
    assert!(!slots.contains_key("1"));
    assert_eq!(slots.len(), MAX_CONNECTIONS - 1);
}

#[tokio::test(flavor = "current_thread")]
async fn negotiated_steering_targets_the_active_turn_and_keeps_idle_fallback_in_catch() {
    let (chats, live, controls, changed) = setup(None);
    let (client, server) = Channel::duplex();
    let finish = Arc::new(Notify::new());
    let finish_turn = finish.clone();
    let agent = Agent
        .v1()
        .on_receive_request(
            async |request: InitializeRequest, responder, _cx| {
                let mut response = initialize(request);
                response.meta = Some(serde_json::from_value(json!({"steering":{"supported":true}}))?);
                responder.respond(response)
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async |_: NewSessionRequest, responder, _cx| responder.respond(NewSessionResponse::new("s")),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async move |_: PromptRequest, responder, cx| {
                let finish = finish_turn.clone();
                cx.spawn(async move {
                    finish.notified().await;
                    responder.respond(PromptResponse::new(StopReason::EndTurn))
                })
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async |request: UntypedMessage, responder, _cx| {
                assert_eq!(request.method(), "_session/steering");
                let params = request.params();
                assert_eq!(params["sessionId"], "s");
                assert_eq!(params["_meta"]["steering"]["idleBehavior"], "promptRequired");
                let outcome = match params["prompt"][0]["text"].as_str() {
                    Some("adjust") => "injected",
                    Some("idle race") => "promptRequired",
                    _ => "unknown",
                };
                responder.respond(json!({ "outcome": outcome }))
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_to(server);
    let ui = async {
        let ready = until(&live, &changed, |s| s.phase == ChatPhase::Ready).await;
        assert!(ready.can_steer);
        assert!(matches!(
            chats.steer("runtime-1", 0, "idle".into()).await,
            ChatSteerOutcome::Rejected { .. }
        ));
        chats.prompt("runtime-1", "original").expect("send");
        assert!(matches!(
            chats.steer("runtime-1", 0, "stale".into()).await,
            ChatSteerOutcome::Rejected { .. }
        ));
        assert_eq!(
            chats.steer("runtime-1", 1, "idle race".into()).await,
            ChatSteerOutcome::Rejected {
                failure: catch_domain::ChatFailure::ChatIssue {
                    reason: catch_domain::ChatIssue::FollowupClosed
                },
            },
        );
        assert!(matches!(
            chats.steer("runtime-1", 1, "unknown outcome".into()).await,
            ChatSteerOutcome::Unconfirmed { .. }
        ));
        assert_eq!(live.snapshot().entries.len(), 1);
        assert_eq!(chats.steer("runtime-1", 1, "adjust".into()).await, ChatSteerOutcome::Injected);
        let current = live.snapshot();
        assert_eq!(current.phase, ChatPhase::Running);
        assert_eq!(current.turn, 1);
        assert_eq!(current.entries[1].text, "adjust");
        assert!(current.entries[1].id.starts_with("steer-1-"));
        finish.notify_one();
        until(&live, &changed, |s| s.phase == ChatPhase::Ready).await;
        chats.close("runtime-1").expect("close");
    };
    let (client, server, ()) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(runtime::run(client, live.clone(), controls), agent, ui)
    })
    .await
    .expect("steering completes alongside the original prompt");
    client.expect("client");
    server.expect("agent");
}

#[test]
fn copied_output_is_redacted_after_user_edits() {
    let text = format!("user added: API_TOKEN={}", "verySecretToken123");
    let redacted = redact_text(&text);
    assert_eq!(redacted.masked, 1);
    assert!(!redacted.markdown.contains("verySecretToken123"));
}

#[tokio::test(flavor = "current_thread")]
async fn handoff_sends_the_exact_preview_once_and_waits_for_a_form_answer() {
    let (chats, live, controls, changed) = setup(None);
    let text = catch_source::relay::wrap("codex", "source-1", "继续修复", "补测试").unwrap();
    live.edit(|s| s.initial_prompt = Some(text.clone()));
    let (client, server) = Channel::duplex();
    let agent = Agent.v1()
        .on_receive_request(async |r: InitializeRequest, responder, _| responder.respond(initialize(r)), agent_client_protocol::on_receive_request!())
        .on_receive_request(async |r: NewSessionRequest, responder, _| {
            assert_eq!(r.cwd, PathBuf::from("/worktree/exact"));
            responder.respond(NewSessionResponse::new("handoff"))
        }, agent_client_protocol::on_receive_request!())
        .on_receive_request(async move |r: PromptRequest, responder, cx| {
            assert_eq!(serde_json::to_value(&r).unwrap()["prompt"][0]["text"], text);
            let work = cx.clone();
            cx.spawn(async move {
                let form: CreateElicitationRequest = serde_json::from_value(json!({
                    "mode":"form", "sessionId":r.session_id, "message":"Choose an approach", "requestedSchema":{
                    "type":"object","properties":{"choice":{"type":"string","enum":["A","B"]}},"required":["choice"]}
                }))?;
                let answer = work.send_request(form).block_task().await?;
                assert_eq!(serde_json::to_value(answer).unwrap()["content"]["choice"], "B");
                responder.respond(PromptResponse::new(StopReason::EndTurn))
            })
        }, agent_client_protocol::on_receive_request!()).connect_to(server);
    let ui = async {
        let pending = until(&live, &changed, |v| !v.requests.is_empty()).await;
        assert_eq!(pending.turn, 1);
        let shown: Vec<_> = pending.entries.iter().map(|e| (e.kind.clone(), e.text.as_str())).collect();
        assert_eq!(shown, [(ChatKind::Context, "继续修复"), (ChatKind::User, "补测试")]);
        assert!(chats.prompt("runtime-1", "duplicate").is_err());
        let request = &pending.requests[0].id;
        assert!(
            chats.respond("runtime-1", request, r#"{"action":"accept","content":{"choice":"C"}}"#).is_err()
        );
        chats.respond("runtime-1", request, r#"{"action":"accept","content":{"choice":"B"}}"#).unwrap();
        until(&live, &changed, |v| v.phase == ChatPhase::Ready).await;
        chats.close("runtime-1").unwrap();
    };
    let (client, server, ()) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(runtime::run(client, live.clone(), controls), agent, ui)
    })
    .await
    .unwrap();
    client.unwrap();
    server.unwrap();
}

#[tokio::test(flavor = "current_thread")]
async fn adapter_exit_is_an_error_and_never_retries_or_invents_a_session() {
    let (_chats, live, controls, _) = setup(Some("source"));
    let (client, server) = Channel::duplex();
    drop(server);
    let result = tokio::time::timeout(Duration::from_secs(2), runtime::run(client, live.clone(), controls))
        .await
        .unwrap();
    assert!(result.is_err());
    assert_eq!(live.snapshot().turn, 0);
    assert_eq!(live.snapshot().session_id.as_deref(), Some("source"));
}
