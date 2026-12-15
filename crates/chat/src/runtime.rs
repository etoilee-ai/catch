use std::panic::AssertUnwindSafe;
use std::sync::Arc;
use std::time::Duration;
use std::{future::Future, pin::Pin};

use agent_client_protocol::schema::ProtocolVersion;
use agent_client_protocol::v1::{ConnectionTo, schema::*};
use agent_client_protocol::{Agent, Client, UntypedMessage};
use catch_domain::{ChatIssue, ChatPhase, ChatRequest, ChatRunEnd, ChatSteerOutcome};
use serde_json::json;
use tokio::sync::{mpsc, oneshot};

use super::{ChatError, Control, input::Submission, requests, state::Live};

const OPEN_TIMEOUT: Duration = Duration::from_secs(60);
const CANCEL_TIMEOUT: Duration = Duration::from_secs(10);
const STEER_TIMEOUT: Duration = Duration::from_secs(10);
const STEER_METHOD: &str = "_session/steering";
type SteerReply = oneshot::Sender<ChatSteerOutcome>;
type SteerResult = (Submission, SteerReply, ChatSteerOutcome);
type PendingSteer<'a> = Pin<Box<dyn Future<Output = SteerResult> + 'a>>;

pub(super) fn start(
    config: impl Into<crate::launch::Config>,
    live: Arc<Live>,
    controls: mpsc::UnboundedReceiver<Control>,
    stopping: tokio::sync::watch::Receiver<bool>,
    work: catch_domain::shutdown::Work,
) -> Result<(), ChatError> {
    let config = config.into();
    std::thread::Builder::new().name("catch-chat".into()).spawn(move || {
        let protocol_live = live.clone();
        // `process::run` turns a panic in the protocol into a failure and still stops the agent. A
        // panic in its own code drops the agent's handle without a wait: the work stays unconfirmed,
        // so quit and update report BACKEND_EXIT_UNCONFIRMED instead of an exit, and the
        // conversation still ends as failed.
        let result =
            std::panic::catch_unwind(AssertUnwindSafe(
                || match tokio::runtime::Builder::new_current_thread().enable_all().build() {
                    Ok(runtime) => {
                        runtime.block_on(super::process::run(config, protocol_live, controls, stopping, work))
                    }
                    Err(error) => {
                        work.confirm();
                        Err(ChatError::Message(error.to_string()))
                    }
                },
            ))
            .unwrap_or_else(|_| Err(ChatIssue::RuntimePanicked.into()));
        if let Err(error) = result {
            let _ = live.end_with_process_error(error);
        }
    })?;
    Ok(())
}

#[cfg(test)]
pub(super) async fn run(
    transport: impl agent_client_protocol::ConnectTo<Client> + 'static,
    live: Arc<Live>,
    mut controls: mpsc::UnboundedReceiver<Control>,
) -> Result<(), ChatError> {
    run_attempt(transport, live, &mut controls, Arc::default()).await
}

pub(super) async fn run_attempt(
    transport: impl agent_client_protocol::ConnectTo<Client> + 'static,
    live: Arc<Live>,
    controls: &mut mpsc::UnboundedReceiver<Control>,
    startup: Arc<crate::startup::Startup>,
) -> Result<(), ChatError> {
    if live.lock().protocol_v2 {
        return super::runtime_v2::run(transport, live, controls, startup).await;
    }
    let updates = live.clone();
    let permissions = live.clone();
    let forms = live.clone();
    let observed = live.clone();
    let opening_state = live.clone();
    let outcome = startup.clone();
    let result = Client
        .v1()
        .on_receive_notification(
            async move |notification: SessionNotification, _cx| {
                let expected = updates.identity().1;
                if expected.as_deref().is_some_and(|id| id != notification.session_id.to_string()) {
                    return Ok(());
                }
                let value =
                    serde_json::to_value(notification.update).map_err(agent_client_protocol::Error::from)?;
                if let Err(error) = updates.edit(|s| s.update(&value)) {
                    updates.fail(error);
                    return Err(agent_client_protocol::Error::internal_error());
                }
                Ok(())
            },
            agent_client_protocol::on_receive_notification!(),
        )
        .on_receive_request(
            async move |request: RequestPermissionRequest, responder, cx| {
                let value = serde_json::to_value(&request).map_err(agent_client_protocol::Error::from)?;
                let (phase, session_id) = permissions.identity();
                let receive = (phase == ChatPhase::Running
                    && session_id.as_deref() == Some(&request.session_id.to_string()))
                .then(|| permissions.request(requests::permission(&value)));
                // Waiting for a human must not occupy ACP's serial dispatch loop.
                cx.spawn(async move {
                    let answer = match receive {
                        Some(receive) => receive.await.unwrap_or_else(|_| requests::cancelled_permission()),
                        None => requests::cancelled_permission(),
                    };
                    let response: RequestPermissionResponse =
                        serde_json::from_value(answer).map_err(agent_client_protocol::Error::from)?;
                    responder.respond(response)
                })
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async move |request: CreateElicitationRequest, responder, cx| {
                let receive = form_request(&forms, request)?;
                cx.spawn(async move {
                    let answer = match receive {
                        Some(receive) => receive.await.unwrap_or_else(|_| json!({"action":"cancel"})),
                        None => json!({"action":"decline"}),
                    };
                    let response: CreateElicitationResponse =
                        serde_json::from_value(answer).map_err(agent_client_protocol::Error::from)?;
                    responder.respond(response)
                })
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_with(transport, |connection: ConnectionTo<Agent>| {
            startup.connected(connection.clone().into_raw());
            serve(connection, live, controls, startup)
        })
        .await
        .map_err(|error| {
            if error.code == agent_client_protocol::ErrorCode::AUTH_REQUIRED {
                opening_state.edit(|state| state.view.auth_required = true);
            }
            outcome.error(&error)
        });
    result?;
    if !super::inactive(&observed.identity().0) {
        return Err(ChatIssue::ConnectionClosed.into());
    }
    Ok(())
}

/// Opens the session, sends the first prompt and then each control until the user closes the chat
/// or the agent stops.
async fn serve(
    connection: ConnectionTo<Agent>,
    live: Arc<Live>,
    controls: &mut mpsc::UnboundedReceiver<Control>,
    startup: Arc<crate::startup::Startup>,
) -> Result<(), agent_client_protocol::Error> {
    let opening = open(&connection, &live, &startup);
    tokio::pin!(opening);
    let Some(session) = (tokio::select! {
        result = tokio::time::timeout(OPEN_TIMEOUT, &mut opening) => {
            result.map_err(|_| { startup.timed_out(); agent_client_protocol::Error::internal_error() })??
        },
        _ = controls.recv() => { live.edit(|s| s.view.phase = ChatPhase::Closed); return Ok(()); },
    }) else {
        return Ok(());
    };
    let mut first = live
        .edit(crate::state::State::begin_initial_prompt)
        .map_err(|_| agent_client_protocol::Error::internal_error())?;
    loop {
        let control = if let Some(text) = first.take() {
            Control::Prompt(Submission::new(text, catch_domain::InputOrigin::Interactive))
        } else if let Some(control) = controls.recv().await {
            control
        } else {
            break;
        };

        match control {
            Control::Close => {
                live.edit(|s| s.view.phase = ChatPhase::Closed);
                return Ok(());
            }
            Control::Cancel => {}
            Control::Steer { reply, .. } => {
                let _ = reply.send(steer_unavailable().into());
            }
            Control::Prompt(submission) => {
                if !run_turn(&connection, &session, &live, controls, submission).await? {
                    return Ok(());
                }
            }
        }
    }
    Ok(())
}

/// Asks the user to fill in a form the agent requested for the running session; any other form,
/// or a form for another session, is declined without asking.
pub(super) fn form_request(
    live: &Live,
    request: CreateElicitationRequest,
) -> Result<Option<oneshot::Receiver<serde_json::Value>>, agent_client_protocol::Error> {
    let ElicitationMode::Form(form) = request.mode else { return Ok(None) };
    let (phase, id) = live.identity();
    let ours = matches!(&form.scope,
        ElicitationScope::Session(scope) if id.as_deref() == Some(&scope.session_id.to_string()));
    let restoring_work = phase == ChatPhase::Connecting && live.lock().observing_foreground;
    if (phase != ChatPhase::Running && !restoring_work) || !ours {
        return Ok(None);
    }
    let schema = serde_json::to_string(&form.requested_schema).map_err(agent_client_protocol::Error::from)?;
    Ok(Some(live.request(ChatRequest {
        id: String::new(),
        kind: "form".into(),
        title: request.message,
        choices: Vec::new(),
        schema: Some(schema),
    })))
}

async fn run_turn(
    connection: &ConnectionTo<Agent>,
    session: &SessionId,
    live: &Live,
    controls: &mut mpsc::UnboundedReceiver<Control>,
    submission: Submission,
) -> Result<bool, agent_client_protocol::Error> {
    submission.receipt(live, catch_domain::InputDelivery::Unconfirmed, None);
    let response = connection
        .send_request(PromptRequest::new(
            session.clone(),
            vec![ContentBlock::Text(TextContent::new(submission.text.clone()))],
        ))
        .block_task();
    tokio::pin!(response);
    let mut cancel_deadline = None;
    let mut stop = None;
    let mut steering: Option<PendingSteer<'_>> = None;
    loop {
        tokio::select! {
            result = &mut response, if stop.is_none() => {
                match result {
                    Ok(result) => {
                        stop = Some(result.stop_reason);
                        live.edit(|s| s.pending.clear());
                    }
                    // The agent closed its output mid-turn, as a process that exits does. `run`
                    // reports the closed connection, with the agent's last output, and the turn
                    // ends as interrupted, not failed.
                    Err(error) if agent_client_protocol::is_incoming_transport_closed(&error) => {
                        return Ok(false);
                    }
                    Err(error) => {
                        if error.code == agent_client_protocol::ErrorCode::INVALID_PARAMS {
                            submission.receipt(live, catch_domain::InputDelivery::Rejected, None);
                        }
                        let detail = catch_redact::redact(&error.to_string()).text;
                        let issue = ChatIssue::RequestFailed { detail: catch_domain::SystemText::verbatim(detail) };
                        live.edit(|state| {
                            state.view.auth_required |= error.code == agent_client_protocol::ErrorCode::AUTH_REQUIRED;
                            state.run_end = Some(ChatRunEnd::Failed { reason: Some(issue.clone()) });
                        });
                        live.fail(issue.into());
                        return Ok(false);
                    }
                }
            }
            (submission, reply, result) = async {
                steering.as_mut().expect("pending steering request").await
            }, if steering.is_some() => {
                steering = None;
                live.edit(|s| s.settle_steer(submission.text, result == ChatSteerOutcome::Injected));
                let _ = reply.send(result);
            }
            command = controls.recv() => match command {
                Some(Control::Cancel) if stop.is_none() => {
                    connection.send_notification(CancelNotification::new(session.clone()))?;
                    cancel_deadline = Some(tokio::time::Instant::now() + CANCEL_TIMEOUT);
                }
                Some(Control::Steer { turn, submission, reply }) => {
                    let reserved = live.edit(|s| {
                        if stop.is_some() || steering.is_some() || !s.view.can_steer
                            || s.view.phase != ChatPhase::Running || s.view.turn != turn {
                            return Err(steer_unavailable());
                        }
                        s.reserve_steer(&submission.text)
                    });
                    if let Err(error) = reserved {
                        let _ = reply.send(error.into());
                    } else {
                        steering = Some(Box::pin(steer(connection, session, live, submission, reply)));
                    }
                }
                Some(Control::Prompt(_) | Control::Cancel) => {}
                Some(Control::Close) | None => {
                    live.edit(|s| s.view.phase = ChatPhase::Closed);
                    return Ok(false);
                }
            },
            () = async {
                if let Some(deadline) = cancel_deadline { tokio::time::sleep_until(deadline).await; }
                else { std::future::pending::<()>().await; }
            }, if stop.is_none() => {
                live.fail(ChatIssue::CancellationTimedOut.into());
                return Ok(false);
            }
        }
        // Publish readiness only after any final steering result, so a new prompt can't put the
        // confirmed follow-up into a different turn.
        if steering.is_none()
            && let Some(reason) = stop.take()
        {
            live.edit(|s| {
                if reason == StopReason::EndTurn && s.view.phase == ChatPhase::Running {
                    s.mark_final_reply();
                }
                s.run_end = Some(match reason {
                    StopReason::EndTurn => ChatRunEnd::Completed,
                    StopReason::Cancelled => ChatRunEnd::Stopped,
                    other => ChatRunEnd::Failed {
                        reason: match other {
                            StopReason::MaxTokens => Some(ChatIssue::MaxTokens),
                            StopReason::MaxTurnRequests => Some(ChatIssue::MaxTurnRequests),
                            StopReason::Refusal => Some(ChatIssue::Refusal),
                            _ => None,
                        },
                    },
                });
                if matches!(s.view.phase, ChatPhase::Running | ChatPhase::Cancelling) {
                    s.view.phase = ChatPhase::Ready;
                }
                s.view.stop_reason = Some(format!("{reason:?}"));
            });
            return Ok(true);
        }
    }
}

pub(super) fn steer_unavailable() -> ChatError {
    ChatError::Issue(catch_domain::ChatIssue::FollowupClosed)
}

pub(super) fn unconfirmed_steer() -> ChatSteerOutcome {
    ChatSteerOutcome::Unconfirmed {
        message: "The agent did not confirm delivery. Check its history before sending again.".into(),
    }
}

async fn steer(
    connection: &ConnectionTo<Agent>,
    session: &SessionId,
    live: &Live,
    submission: Submission,
    reply: SteerReply,
) -> SteerResult {
    submission.receipt(live, catch_domain::InputDelivery::Unconfirmed, None);
    let params = json!({
        "sessionId": session,
        "prompt": [{ "type": "text", "text": submission.text }],
        "_meta": { "steering": { "idleBehavior": "promptRequired" } }
    });
    let request = UntypedMessage::new(STEER_METHOD, params).expect("serializable steering parameters");
    let request = connection.send_request(request).block_task();
    let result = match tokio::time::timeout(STEER_TIMEOUT, request).await {
        Ok(Ok(response)) => match response["outcome"].as_str() {
            Some("injected") => ChatSteerOutcome::Injected,
            Some("promptRequired") => steer_unavailable().into(),
            _ => unconfirmed_steer(),
        },
        Err(_) | Ok(Err(_)) => unconfirmed_steer(),
    };
    if matches!(result, ChatSteerOutcome::Rejected { .. }) {
        submission.receipt(live, catch_domain::InputDelivery::Rejected, None);
    }
    (submission, reply, result)
}

async fn open(
    connection: &ConnectionTo<Agent>,
    live: &Live,
    startup: &crate::startup::Startup,
) -> Result<Option<SessionId>, agent_client_protocol::Error> {
    let capabilities: ClientCapabilities = serde_json::from_value(json!({"elicitation":{"form":{}}}))?;
    let init = connection
        .send_request(
            InitializeRequest::new(ProtocolVersion::V1)
                .client_info(Implementation::new("catch", env!("CARGO_PKG_VERSION")))
                .client_capabilities(capabilities),
        )
        .block_task()
        .await?;
    startup.initialized();
    if init.protocol_version != ProtocolVersion::V1 {
        live.fail(crate::startup::failure(
            catch_domain::ChatStartupStage::Initialize,
            catch_domain::ChatStartupReason::Protocol,
            &format!("Expected ACP v1, received {:?}", init.protocol_version),
        ));
        return Err(agent_client_protocol::Error::internal_error());
    }
    let view = live.snapshot();
    let can_steer = init
        .meta
        .as_ref()
        .and_then(|meta| meta.get("steering"))
        .is_some_and(|meta| meta["supported"] == true);
    let session = if let Some(id) = view.session_id {
        if !init.agent_capabilities.load_session {
            live.fail(ChatIssue::ReopenUnsupported.into());
            return Err(agent_client_protocol::Error::internal_error());
        }
        if let Err(error) =
            connection.send_request(LoadSessionRequest::new(id.clone(), view.cwd)).block_task().await
        {
            let occupied = live.lock().occupied_reason;
            if occupied.is_some()
                && error.code == agent_client_protocol::ErrorCode::INVALID_REQUEST
                && error.data.as_ref().and_then(|data| data["reason"].as_str()) == occupied
            {
                let _ = live.end_with_error(ChatPhase::Occupied, ChatError::Message(error.to_string()));
                return Ok(None);
            }
            return Err(error);
        }
        SessionId::new(id)
    } else {
        connection.send_request(NewSessionRequest::new(view.cwd)).block_task().await?.session_id
    };
    live.edit(|s| {
        s.view.session_id = Some(session.to_string());
        s.view.can_steer = can_steer;
        s.view.phase = if s.initial_prompt.is_some() { ChatPhase::Connecting } else { ChatPhase::Ready };
        // The replay is over, so its last user message is complete.
        s.finish_loading()
    })
    .map_err(|_| agent_client_protocol::Error::internal_error())?;
    startup.opened();
    Ok(Some(session))
}
