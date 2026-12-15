//! Insertion acknowledgement and foreground completion are separate ACP v2 facts.
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use agent_client_protocol::schema::ProtocolVersion;
use agent_client_protocol::v2::{ConnectionTo, schema::*};
use agent_client_protocol::{Agent, Client};
use catch_domain::{ChatIssue, ChatPhase, InputOrigin};
use serde_json::json;
use tokio::sync::{mpsc, watch};

use crate::{ChatError, Control, input::Submission, requests, state::Live};

pub(super) mod projection;
mod turns;

#[derive(Clone)]
pub(super) struct Foreground {
    active: u64,
    idle: bool,
    stop: Option<String>,
    failure: Option<ChatIssue>,
    auth_required: bool,
}

impl Default for Foreground {
    fn default() -> Self {
        Self { active: 0, idle: true, stop: None, failure: None, auth_required: false }
    }
}

pub(super) async fn run(
    transport: impl agent_client_protocol::ConnectTo<Client> + 'static,
    live: Arc<Live>,
    controls: &mut mpsc::UnboundedReceiver<Control>,
    startup: Arc<crate::startup::Startup>,
) -> Result<(), ChatError> {
    let (states, foreground) = watch::channel(Foreground::default());
    let replay_complete = Arc::new(AtomicBool::new(false));
    let replayed = replay_complete.clone();
    let updates = live.clone();
    let permissions = live.clone();
    let forms = live.clone();
    let observed = live.clone();
    let outcome = startup.clone();
    let result = Client
        .v2()
        .on_receive_notification(
            async move |n: UpdateSessionNotification, _| {
                let expected = updates.identity().1;
                if expected.as_deref().is_none_or(|id| id != n.session_id.to_string()) {
                    return Ok(());
                }
                let value = serde_json::to_value(n.update)?;
                if value["sessionUpdate"] == "state_update" {
                    let replaying = {
                        let state = updates.lock();
                        !state.recorded_history
                            && state.view.phase == ChatPhase::Connecting
                            && !replayed.load(Ordering::Acquire)
                    };
                    if !replaying {
                        foreground_update(&updates, &states, &value);
                    }
                    return Ok(());
                }
                let result = updates.edit(|s| {
                    if value["sessionUpdate"] == "replay_complete" {
                        if !replayed.load(Ordering::Acquire)
                            && !s.recorded_history
                            && s.view.phase == ChatPhase::Connecting
                        {
                            s.finish_history()?;
                            replayed.store(true, Ordering::Release);
                        }
                        Ok(())
                    } else {
                        s.update_v2(&value)
                    }
                });
                if let Err(error) = result {
                    updates.fail(error);
                    updates.ended.notify_one();
                    return Err(agent_client_protocol::Error::internal_error());
                }
                Ok(())
            },
            agent_client_protocol::on_receive_notification!(),
        )
        .on_receive_request(
            async move |r: RequestPermissionRequest, responder, cx| {
                let (phase, id) = permissions.identity();
                let restoring_work =
                    phase == ChatPhase::Connecting && permissions.lock().observing_foreground;
                let receive = ((phase == ChatPhase::Running || restoring_work)
                    && id.as_deref() == Some(&r.session_id.to_string()))
                .then(|| {
                    permissions.request(requests::permission(
                        &serde_json::to_value(&r).expect("permission serializes"),
                    ))
                });
                cx.spawn(async move {
                    let answer = match receive {
                        Some(rx) => rx.await.unwrap_or_else(|_| requests::cancelled_permission()),
                        None => requests::cancelled_permission(),
                    };
                    responder.respond(serde_json::from_value::<RequestPermissionResponse>(answer)?)
                })
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async move |r: CreateElicitationRequest, responder, cx| {
                let request = serde_json::from_value::<
                    agent_client_protocol::v1::schema::CreateElicitationRequest,
                >(serde_json::to_value(r)?)?;
                let receive = crate::runtime::form_request(&forms, request)?;
                cx.spawn(async move {
                    let answer = match receive {
                        Some(rx) => rx.await.unwrap_or_else(|_| json!({"action":"cancel"})),
                        None => json!({"action":"decline"}),
                    };
                    responder.respond(serde_json::from_value::<CreateElicitationResponse>(answer)?)
                })
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_with(transport, |connection: ConnectionTo<Agent>| {
            startup.connected(connection.clone().into_raw());
            serve(connection, live, controls, foreground, replay_complete, startup)
        })
        .await;
    result.map_err(|e| {
        if e.code == agent_client_protocol::ErrorCode::AUTH_REQUIRED {
            observed.edit(|s| s.view.auth_required = true);
        }
        outcome.error(&e)
    })?;
    if !crate::inactive(&observed.identity().0) {
        return Err(ChatIssue::ConnectionClosed.into());
    }
    Ok(())
}

fn foreground_update(live: &Live, states: &watch::Sender<Foreground>, value: &serde_json::Value) {
    match value["state"].as_str() {
        Some("idle" | "running" | "requires_action") => {}
        // `unknown` asks for an indeterminate presentation the view cannot show yet. Keeping
        // the last confirmed state starts, ends and counts no turn. The bundled adapters send it
        // only for subagent sessions, so seeing it here means an adapter changed.
        Some("unknown") => {
            tracing::warn!("agent reported unknown foreground activity; keeping the last confirmed state");
            return;
        }
        _ => return,
    }
    states.send_modify(|s| {
        let idle = value["state"] == "idle";
        if s.idle && !idle {
            s.active += 1;
        }
        s.idle = idle;
        s.stop = value["stopReason"].as_str().map(str::to_owned);
        let error = value
            .get("error")
            .and_then(|v| serde_json::from_value::<agent_client_protocol::Error>(v.clone()).ok());
        s.auth_required =
            error.as_ref().is_some_and(|e| e.code == agent_client_protocol::ErrorCode::AUTH_REQUIRED);
        s.failure = error.map(|e| ChatIssue::RequestFailed {
            detail: catch_domain::SystemText::verbatim(catch_redact::redact(&e.to_string()).text),
        });
    });
    if value["state"] != "idle" {
        live.edit(|s| {
            let restoring = s.view.phase == ChatPhase::Connecting && s.initial_prompt.is_none();
            if (s.view.phase == ChatPhase::Ready || restoring) && !s.observing_foreground {
                s.observing_foreground = true;
                s.view.turn += 1;
                if !restoring {
                    s.view.phase = ChatPhase::Running;
                }
            }
        });
    }
}

async fn serve(
    connection: ConnectionTo<Agent>,
    live: Arc<Live>,
    controls: &mut mpsc::UnboundedReceiver<Control>,
    mut foreground: watch::Receiver<Foreground>,
    replay_complete: Arc<AtomicBool>,
    startup: Arc<crate::startup::Startup>,
) -> Result<(), agent_client_protocol::Error> {
    let opening = open(&connection, &live, &replay_complete, &startup);
    tokio::pin!(opening);
    let session = tokio::select! {
        r=tokio::time::timeout(Duration::from_secs(60),&mut opening)=>r.map_err(|_| { startup.timed_out(); agent_client_protocol::Error::internal_error() })??,
        _=controls.recv()=>{live.edit(|s|s.view.phase=ChatPhase::Closed);return Ok(());}
    };
    let Some(session) = session else {
        return Ok(());
    };
    let mut first = live
        .edit(crate::state::State::begin_initial_prompt)
        .map_err(|_| agent_client_protocol::Error::internal_error())?;
    loop {
        if first.is_none() && live.edit(|s| std::mem::take(&mut s.observing_foreground)) {
            if !turns::run(&connection, &session, &live, controls, &mut foreground, None, None).await? {
                return Ok(());
            }
            continue;
        }
        let command = if let Some(text) = first.take() {
            Some(Control::Prompt(Submission::new(text, InputOrigin::Interactive)))
        } else {
            tokio::select! {
                command = controls.recv() => command,
                changed = foreground.changed() => { if changed.is_err() { return Ok(()); } continue; }
            }
        };
        // A state callback can establish Running while this actor waits in the idle select.
        // Hand its already-dequeued control into that observed turn rather than treating it as idle.
        if live.edit(|s| std::mem::take(&mut s.observing_foreground)) {
            if !turns::run(&connection, &session, &live, controls, &mut foreground, None, command).await? {
                return Ok(());
            }
            continue;
        }
        match command {
            Some(Control::Prompt(input)) => {
                if !turns::run(&connection, &session, &live, controls, &mut foreground, Some(input), None)
                    .await?
                {
                    return Ok(());
                }
            }
            Some(Control::Cancel) => {}
            Some(Control::Steer { reply, .. }) => {
                let _ = reply.send(crate::runtime::steer_unavailable().into());
            }
            Some(Control::Close) | None => {
                live.edit(|s| s.view.phase = ChatPhase::Closed);
                return Ok(());
            }
        }
    }
}

async fn open(
    connection: &ConnectionTo<Agent>,
    live: &Live,
    replay_complete: &AtomicBool,
    startup: &crate::startup::Startup,
) -> Result<Option<SessionId>, agent_client_protocol::Error> {
    let init = connection
        .send_request(
            InitializeRequest::new(
                ProtocolVersion::V2,
                Implementation::new("catch", env!("CARGO_PKG_VERSION")),
            )
            .capabilities(serde_json::from_value(json!({"elicitation":{"form":{}}}))?),
        )
        .block_task()
        .await?;
    startup.initialized();
    if init.protocol_version != ProtocolVersion::V2 || init.capabilities.session.is_none() {
        live.fail(crate::startup::failure(
            catch_domain::ChatStartupStage::Initialize,
            catch_domain::ChatStartupReason::Protocol,
            &format!(
                "Expected ACP v2 with session capability; received {:?}, session capability: {}",
                init.protocol_version,
                init.capabilities.session.is_some()
            ),
        ));
        return Err(agent_client_protocol::Error::internal_error());
    }
    let view = live.summary();
    let can_steer =
        init.meta.as_ref().is_some_and(|m| m.get("steering").is_some_and(|s| s["supported"] == true));
    let session = if let Some(id) = view.session_id {
        let request = ResumeSessionRequest::new(id.clone(), std::path::PathBuf::from(view.cwd));
        let replay_requested = !live.lock().recorded_history;
        replay_complete.store(false, Ordering::Release);
        // The source baseline owns recorded words. Replay is requested only for its fallback.
        let request = if !replay_requested {
            request
        } else {
            request.replay_from(ReplayFrom::Start(ReplayFromStart::new()))
        };
        if let Err(error) = connection.send_request(request).block_task().await {
            let occupied = live.lock().occupied_reason;
            if error.code == agent_client_protocol::ErrorCode::INVALID_REQUEST
                && occupied.is_some()
                && error.data.as_ref().and_then(|d| d["reason"].as_str()) == occupied
            {
                let _ = live.end_with_error(ChatPhase::Occupied, ChatError::Message(error.to_string()));
                return Ok(None);
            }
            return Err(error);
        }
        if replay_requested && !replay_complete.load(Ordering::Acquire) {
            live.fail(crate::startup::failure(
                catch_domain::ChatStartupStage::Session,
                catch_domain::ChatStartupReason::Protocol,
                "Agent history replay ended without replay_complete.",
            ));
            return Err(agent_client_protocol::Error::internal_error());
        }
        SessionId::new(id)
    } else {
        connection
            .send_request(NewSessionRequest::new(std::path::PathBuf::from(view.cwd)))
            .block_task()
            .await?
            .session_id
    };
    live.edit(|s| {
        s.view.session_id = Some(session.to_string());
        s.view.can_steer = can_steer;
        s.view.phase = if s.observing_foreground {
            ChatPhase::Running
        } else if s.initial_prompt.is_some() {
            ChatPhase::Connecting
        } else {
            ChatPhase::Ready
        };
        s.finish_loading()
    })
    .map_err(|_| agent_client_protocol::Error::internal_error())?;
    startup.opened();
    Ok(Some(session))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn agent_initiated_state_establishes_request_admission_before_the_actor_can_run_again() {
        let (_, live, _, _) = crate::tests::setup_with(Some("s"), |c| c);
        live.edit(|s| s.view.phase = ChatPhase::Ready);
        let (states, _) = watch::channel(Foreground::default());
        foreground_update(&live, &states, &json!({"state":"running"}));
        assert_eq!(live.identity().0, ChatPhase::Running);
        assert_eq!(live.snapshot().turn, 1);
        foreground_update(&live, &states, &json!({"state":"running"}));
        assert_eq!(live.snapshot().turn, 1);
    }
}
