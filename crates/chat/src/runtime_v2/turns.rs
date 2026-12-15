use super::Foreground;
use crate::{Control, input::Submission, state::Live};
use agent_client_protocol::v2::{ConnectionTo, schema::*};
use agent_client_protocol::{Agent, UntypedMessage};
use catch_domain::{ChatFailure, ChatIssue, ChatPhase, ChatRunEnd, ChatSteerOutcome, InputDelivery};
use serde_json::json;
use std::future::Future;
use std::pin::Pin;
use std::time::Duration;
use tokio::sync::{mpsc, oneshot, watch};

type Steering<'a> =
    Pin<Box<dyn Future<Output = (Submission, oneshot::Sender<ChatSteerOutcome>, ChatSteerOutcome)> + 'a>>;

pub(super) async fn run(
    connection: &ConnectionTo<Agent>,
    session: &SessionId,
    live: &Live,
    controls: &mut mpsc::UnboundedReceiver<Control>,
    foreground: &mut watch::Receiver<Foreground>,
    input: Option<Submission>,
    mut initial_control: Option<Control>,
) -> Result<bool, agent_client_protocol::Error> {
    let before = {
        let state = foreground.borrow();
        if input.is_some() && state.idle { state.active } else { state.active.saturating_sub(1) }
    };
    let mut acknowledged = input.is_none();
    let response = async {
        let Some(input) = input.as_ref() else {
            return std::future::pending().await;
        };
        input.receipt(live, InputDelivery::Unconfirmed, None);
        let request = PromptRequest::new(
            session.clone(),
            vec![ContentBlock::Text(TextContent::new(input.text.clone()))],
        )
        .idempotency_key(IdempotencyKey::new(input.id.clone()).expect("generated UUID is a valid key"));
        connection.send_request(request).block_task().await
    };
    tokio::pin!(response);
    let mut cancel_deadline = None;
    let mut steering: Option<Steering<'_>> = None;
    loop {
        if crate::inactive(&live.identity().0) {
            return Ok(false);
        }
        let state = foreground.borrow().clone();
        // A coalesced running+idle cycle can already be consumed when observation starts.
        if acknowledged
            && steering.is_none()
            && initial_control.is_none()
            && state.active > before
            && state.idle
        {
            finish(live, &state);
            return Ok(!crate::inactive(&live.identity().0));
        }
        tokio::select! {
            result=&mut response, if !acknowledged=> {
                let input = input.as_ref().expect("only a submitted prompt has an RPC acknowledgement");
                acknowledged=true;
                match result {
                    Ok(reply)=> {
                        let native=reply.message_id.to_string();
                        if native.is_empty() { live.fail(ChatIssue::ProtocolMismatch.into());return Ok(false); }
                        input.receipt(live,InputDelivery::Inserted,Some(native.clone()));
                        if let Err(error)=live.edit(|s| s.bind_prompt_id(&native)) {live.fail(error);return Ok(false);}
                    }
                    Err(e) if cancel_deadline.is_some() && e.code==agent_client_protocol::ErrorCode::REQUEST_CANCELLED=>{
                        input.receipt(live,InputDelivery::Rejected,None);
                        let state=foreground.borrow();
                        if state.idle && state.active==before {
                            finish(live,&Foreground { stop:Some("cancelled".into()), ..Default::default() });
                            return Ok(true);
                        }
                    },
                    Err(e) if agent_client_protocol::is_incoming_transport_closed(&e)=>return Ok(false),
                    Err(e)=> {
                        if e.code==agent_client_protocol::ErrorCode::INVALID_PARAMS { input.receipt(live,InputDelivery::Rejected,None); }
                        let issue = ChatIssue::RequestFailed {detail:catch_domain::SystemText::verbatim(catch_redact::redact(&e.to_string()).text)};
                        live.edit(|s| {
                            s.view.auth_required |= e.code==agent_client_protocol::ErrorCode::AUTH_REQUIRED;
                            s.run_end = Some(ChatRunEnd::Failed { reason:Some(issue.clone()) });
                        });
                        live.fail(issue.into());
                        return Ok(false);
                    }
                }
            }
            changed=foreground.changed()=>{if changed.is_err(){return Ok(false);}},
            (submission,reply,outcome)=async{steering.as_mut().expect("pending steering").await},if steering.is_some()=> {
                steering=None;
                live.edit(|s|s.settle_steer(submission.text,outcome==ChatSteerOutcome::Injected));
                let _=reply.send(outcome);
            }
            command=async {if let Some(control)=initial_control.take() {Some(control)} else {controls.recv().await}}=>match command {
                Some(Control::Cancel)=> {
                    connection.send_notification(CancelSessionNotification::new(session.clone()))?;
                    cancel_deadline=Some(tokio::time::Instant::now()+Duration::from_secs(10));
                }
                Some(Control::Steer {turn,submission,reply})=> {
                    let allowed=live.edit(|s| {
                        if steering.is_some() || s.view.phase!=ChatPhase::Running || !s.view.can_steer || s.view.turn!=turn {
                            return Err(crate::runtime::steer_unavailable());
                        }
                        s.reserve_steer(&submission.text)
                    });
                    if let Err(error)=allowed {let _=reply.send(error.into());}
                    else { steering=Some(Box::pin(steer(connection,session,live,submission,reply))); }
                }
                Some(Control::Prompt(_))=>{},
                Some(Control::Close)|None=>{live.edit(|s|s.view.phase=ChatPhase::Closed);return Ok(false);}
            },
            ()=async{
                if let Some(deadline)=cancel_deadline {tokio::time::sleep_until(deadline).await;}
                else {std::future::pending::<()>().await;}
            }=>{live.fail(ChatIssue::CancellationTimedOut.into());return Ok(false);}
        }
    }
}

fn finish(live: &Live, foreground: &Foreground) {
    let stop = foreground.stop.as_deref();
    live.edit(|s| {
        if !matches!(s.view.phase, ChatPhase::Running | ChatPhase::Cancelling) {
            return;
        }
        if stop == Some("end_turn") && s.view.phase == ChatPhase::Running {
            s.mark_final_reply();
        }
        if stop == Some("error") {
            let reason = foreground.failure.clone().unwrap_or_else(|| ChatIssue::RequestFailed {
                detail: catch_domain::SystemText::verbatim(
                    "The agent reported a foreground error without details.",
                ),
            });
            s.view.auth_required |= foreground.auth_required;
            s.view.error.get_or_insert_with(|| ChatFailure::ChatIssue { reason: reason.clone() });
            s.run_end = Some(ChatRunEnd::Failed { reason: Some(reason) });
            s.view.stop_reason = Some("error".into());
            s.pending.clear();
            s.view.phase = ChatPhase::Failed;
            return;
        }
        s.run_end = Some(match stop {
            Some("end_turn") => ChatRunEnd::Completed,
            Some("cancelled") => ChatRunEnd::Stopped,
            None => ChatRunEnd::Lost {
                reason: ChatFailure::Diagnostic {
                    message: "The agent reported idle without an outcome.".into(),
                },
            },
            other => ChatRunEnd::Failed {
                reason: match other {
                    Some("max_tokens") => Some(ChatIssue::MaxTokens),
                    Some("max_turn_requests") => Some(ChatIssue::MaxTurnRequests),
                    Some("refusal") => Some(ChatIssue::Refusal),
                    _ => None,
                },
            },
        });
        s.pending.clear();
        s.view.phase = ChatPhase::Ready;
        s.view.stop_reason = stop.map(|stop| {
            serde_json::from_value::<agent_client_protocol::v1::schema::StopReason>(json!(stop))
                .map_or_else(|_| stop.to_owned(), |reason| format!("{reason:?}"))
        });
    });
}

async fn steer(
    connection: &ConnectionTo<Agent>,
    session: &SessionId,
    live: &Live,
    submission: Submission,
    reply: oneshot::Sender<ChatSteerOutcome>,
) -> (Submission, oneshot::Sender<ChatSteerOutcome>, ChatSteerOutcome) {
    submission.receipt(live, InputDelivery::Unconfirmed, None);
    let request=UntypedMessage::new("_session/steering",json!({"sessionId":session,
        "prompt":[{"type":"text","text":submission.text}],"_meta":{"steering":{"idleBehavior":"promptRequired"}}}))
        .expect("steering parameters serialize");
    let outcome =
        match tokio::time::timeout(Duration::from_secs(10), connection.send_request(request).block_task())
            .await
        {
            Ok(Ok(r)) if r["outcome"] == "injected" => ChatSteerOutcome::Injected,
            Ok(Ok(r)) if r["outcome"] == "promptRequired" => crate::runtime::steer_unavailable().into(),
            _ => crate::runtime::unconfirmed_steer(),
        };
    if matches!(outcome, ChatSteerOutcome::Rejected { .. }) {
        submission.receipt(live, InputDelivery::Rejected, None);
    }
    (submission, reply, outcome)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(flavor = "current_thread")]
    async fn a_dequeued_cancel_is_delivered_when_foreground_observation_begins() {
        use agent_client_protocol::{Channel, Client};
        let (_, live, _, _) = crate::tests::setup_with(Some("s"), |c| c);
        live.edit(|s| s.view.phase = ChatPhase::Cancelling);
        let (changed, mut foreground) =
            watch::channel(Foreground { active: 1, idle: false, ..Default::default() });
        let (_controls, mut controls) = mpsc::unbounded_channel();
        let (client, server) = Channel::duplex();
        let seen = live.clone();
        let run = Client.v2().connect_with(client, async move |connection: ConnectionTo<Agent>| {
            connection
                .send_request(InitializeRequest::new(
                    agent_client_protocol::schema::ProtocolVersion::V2,
                    Implementation::new("catch", "test"),
                ))
                .block_task()
                .await?;
            run(
                &connection,
                &SessionId::new("s"),
                &seen,
                &mut controls,
                &mut foreground,
                None,
                Some(Control::Cancel),
            )
            .await
        });
        let agent = Agent
            .v2()
            .on_receive_request(
                async |_: InitializeRequest, responder, _| {
                    responder.respond(InitializeResponse::new(
                        agent_client_protocol::schema::ProtocolVersion::V2,
                        Implementation::new("test", "1"),
                    ))
                },
                agent_client_protocol::on_receive_request!(),
            )
            .on_receive_notification(
                async move |r: CancelSessionNotification, _| {
                    assert_eq!(r.session_id.to_string(), "s");
                    changed.send_modify(|s| {
                        s.idle = true;
                        s.stop = Some("cancelled".into());
                    });
                    Ok(())
                },
                agent_client_protocol::on_receive_notification!(),
            )
            .connect_to(server);
        let (result, agent) =
            tokio::time::timeout(Duration::from_secs(1), async { tokio::join!(run, agent) }).await.unwrap();
        assert!(result.unwrap());
        agent.unwrap();
        assert_eq!(live.identity().0, ChatPhase::Ready);
        assert_eq!(live.snapshot().stop_reason.as_deref(), Some("Cancelled"));
    }

    #[tokio::test(flavor = "current_thread")]
    async fn an_already_observed_idle_cycle_finishes_without_another_notification() {
        use agent_client_protocol::{Channel, Client};
        let (_, live, _, _) = crate::tests::setup_with(Some("s"), |c| c);
        live.edit(|s| s.view.phase = ChatPhase::Running);
        let (_changes, mut foreground) =
            watch::channel(Foreground { active: 1, stop: Some("end_turn".into()), ..Default::default() });
        foreground.borrow_and_update();
        let (_controls, mut controls) = mpsc::unbounded_channel();
        let (client, server) = Channel::duplex();
        let seen = live.clone();
        let run = Client.v2().connect_with(client, async move |connection: ConnectionTo<Agent>| {
            run(&connection, &SessionId::new("s"), &seen, &mut controls, &mut foreground, None, None).await
        });
        let (result, agent) = tokio::time::timeout(Duration::from_secs(1), async {
            tokio::join!(run, Agent.v2().connect_to(server))
        })
        .await
        .unwrap();
        assert!(result.unwrap());
        agent.unwrap();
        assert_eq!(live.identity().0, ChatPhase::Ready);
    }

    #[test]
    fn late_foreground_completion_never_revives_a_failed_conversation() {
        let (_, live, _, _) = crate::tests::setup_with(None, |c| c);
        live.edit(|s| s.view.phase = ChatPhase::Running);
        live.fail(ChatIssue::MemoryLimit.into());
        let before = live.snapshot();
        finish(&live, &Foreground { stop: Some("end_turn".into()), ..Default::default() });
        let after = live.snapshot();
        assert_eq!(after.phase, ChatPhase::Failed);
        assert_eq!(after.error, before.error);
        assert_eq!(after.stop_reason, before.stop_reason);
    }
}
