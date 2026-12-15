use super::{setup_with, until};
use crate::{ChatBaseline, runtime};
use agent_client_protocol::{Agent, Channel, v2::schema::*};
use catch_domain::{ChatHistory, ChatKind, ChatPhase, ChatReplyStage, ChatRunEnd, HistoryIssue};
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::sync::Notify;

fn notification(update: Value) -> UpdateSessionNotification {
    UpdateSessionNotification::new("s", serde_json::from_value::<SessionUpdate>(update).unwrap())
}

#[tokio::test(flavor = "current_thread")]
async fn live_output_spans_the_resume_response_after_recorded_or_replayed_history() {
    for (recorded, empty) in [(true, false), (true, true), (false, false)] {
        let (chats, live, controls, changed) = setup_with(Some("s"), |c| c.with_runs(|_| true));
        live.edit(|s| {
            s.protocol_v2 = true;
            let mut entry = crate::state::entry("past".into(), ChatKind::Assistant, "PAST".into());
            entry.message_id = Some("past".into());
            let baseline = if recorded {
                ChatBaseline::Recorded(ChatHistory {
                    agent: "claude-code".into(),
                    session_id: "s".into(),
                    cwd: None,
                    git_branch: None,
                    branches: Vec::new(),
                    archived: None,
                    source_available: true,
                    entries: if empty { Vec::new() } else { vec![entry] },
                    notice: None,
                })
            } else {
                ChatBaseline::Replay { reason: HistoryIssue::ReadLimit }
            };
            s.seed_baseline(baseline).unwrap();
        });
        let release = Arc::new(Notify::new());
        let released = release.clone();
        let (client, server) = Channel::duplex();
        let agent = Agent.v2()
            .on_receive_request(async |r: InitializeRequest, responder, _| responder.respond(super::v2::initialize(r)), agent_client_protocol::on_receive_request!())
            .on_receive_request(async move |r: ResumeSessionRequest, responder, cx| {
                assert_eq!(r.replay_from.is_some(),!recorded);
                if !recorded {
                    cx.send_notification(notification(json!({"sessionUpdate":"agent_message","messageId":"past","content":[{"type":"text","text":"PAST"}]})))?;
                    cx.send_notification(notification(json!({"sessionUpdate":"state_update","state":"running"})))?;
                    cx.send_notification(UpdateSessionNotification::new("s", SessionUpdate::ReplayComplete(ReplayComplete::new())))?;
                }
                for update in [
                    json!({"sessionUpdate":"state_update","state":"running"}),
                    json!({"sessionUpdate":"agent_message","messageId":"answer","content":[]}),
                    json!({"sessionUpdate":"agent_message_chunk","messageId":"answer","content":{"type":"text","text":"HEAD-"}}),
                    json!({"sessionUpdate":"agent_thought_chunk","messageId":"thought","content":{"type":"text","text":"THINK-"}}),
                    json!({"sessionUpdate":"tool_call_update","toolCallId":"t","title":"Read config","kind":"read","status":"in_progress"}),
                ] { cx.send_notification(notification(update))?; }
                responder.respond(ResumeSessionResponse::new())?;
                let release = released.clone();
                let work = cx.clone();
                cx.spawn(async move {
                    release.notified().await;
                    for update in [
                        json!({"sessionUpdate":"agent_message_chunk","messageId":"answer","content":{"type":"text","text":"TAIL"}}),
                        json!({"sessionUpdate":"agent_thought_chunk","messageId":"thought","content":{"type":"text","text":"TAIL"}}),
                        json!({"sessionUpdate":"tool_call_update","toolCallId":"t","status":"completed"}),
                        json!({"sessionUpdate":"agent_message_chunk","messageId":"final","content":{"type":"text","text":"DONE"}}),
                        json!({"sessionUpdate":"state_update","state":"idle","stopReason":"end_turn"}),
                    ] {work.send_notification(notification(update))?;}
                    Ok(())
                })
            }, agent_client_protocol::on_receive_request!()).connect_to(server);
        let ui = async {
            let before = until(&live, &changed, |v| v.phase == ChatPhase::Running).await;
            assert!(
                before.entries.iter().any(|e| e.text == "HEAD-"),
                "live head must arrive before resume completes"
            );
            release.notify_one();
            let done = until(&live, &changed, |v| v.phase == ChatPhase::Ready).await;
            assert_eq!(
                done.entries
                    .iter()
                    .filter(|e| e.kind == ChatKind::Assistant)
                    .map(|e| e.text.as_str())
                    .collect::<Vec<_>>(),
                if empty { vec!["HEAD-TAIL", "DONE"] } else { vec!["PAST", "HEAD-TAIL", "DONE"] }
            );
            assert_eq!(
                done.entries.iter().find(|e| e.message_id.as_deref() == Some("answer")).unwrap().reply_stage,
                Some(ChatReplyStage::Interim)
            );
            assert_eq!(done.entries.last().unwrap().reply_stage, Some(ChatReplyStage::Final));
            if !empty {
                assert_eq!(done.entries[0].reply_stage, None, "history is not live interim progress");
            }
            assert_eq!(done.entries.iter().find(|e| e.kind == ChatKind::Thought).unwrap().text, "THINK-TAIL");
            let tool = done.entries.iter().find(|e| e.kind == ChatKind::Tool).unwrap();
            assert_eq!(tool.title, "Read config");
            assert_eq!(tool.status, "completed");
            assert_eq!(done.turn, 1);
            let runs = chats.seen_runs();
            assert_eq!(runs.len(), 1, "replayed states cannot create live runs");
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
}
