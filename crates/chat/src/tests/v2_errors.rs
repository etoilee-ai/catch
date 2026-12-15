use super::{setup_with, until};
use crate::runtime;
use agent_client_protocol::{Agent, Channel, v2::schema::*};
use catch_domain::{ChatFailure, ChatIssue, ChatPhase, ChatRunEnd};
use serde_json::json;
use std::time::Duration;

#[tokio::test(flavor = "current_thread")]
async fn inserted_prompt_errors_preserve_failure_details_and_authentication_recovery() {
    for code in [-32000, -32603] {
        let (chats, live, controls, changed) = setup_with(None, |c| c.with_runs(|_| true));
        live.lock().protocol_v2 = true;
        let (client, server) = Channel::duplex();
        let agent = Agent.v2()
            .on_receive_request(async |r: InitializeRequest, responder, _| responder.respond(super::v2::initialize(r)), agent_client_protocol::on_receive_request!())
            .on_receive_request(async |_: NewSessionRequest, responder, _| responder.respond(NewSessionResponse::new("s")), agent_client_protocol::on_receive_request!())
            .on_receive_request(async move |r: PromptRequest, responder, cx| {
                responder.respond(PromptResponse::new("native-input"))?;
                for update in [
                    json!({"sessionUpdate":"state_update","state":"running"}),
                    json!({"sessionUpdate":"state_update","state":"idle","stopReason":"error","error":{"code":code,"message":"Connection to Codex was lost. token=sk-abcdefghijklmnopqrstuvwxyz1234567890"}}),
                ] {
                    cx.send_notification(serde_json::from_value::<UpdateSessionNotification>(json!({"sessionId":r.session_id,"update":update}))?)?;
                }
                Ok(())
            }, agent_client_protocol::on_receive_request!()).connect_to(server);
        let ui = async {
            until(&live, &changed, |v| v.phase == ChatPhase::Ready).await;
            chats.prompt("runtime-1", "request").unwrap();
            let done =
                until(&live, &changed, |v| matches!(v.phase, ChatPhase::Ready | ChatPhase::Failed)).await;
            assert_eq!(done.phase, ChatPhase::Failed);
            assert_eq!(done.auth_required, code == -32000);
            assert!(matches!(
                &done.error,
                Some(ChatFailure::ChatIssue { reason: ChatIssue::RequestFailed { .. } })
            ));
            let run = chats.seen_runs().pop().unwrap();
            assert!(matches!(
                run.end,
                Some(ChatRunEnd::Failed { reason: Some(ChatIssue::RequestFailed { .. }) })
            ));
            let recorded = format!("{done:?} {:?}", run.end);
            assert!(recorded.contains("Connection to Codex was lost."));
            assert!(!recorded.contains("sk-abcdefghijklmnopqrstuvwxyz1234567890"));
        };
        let (a, b, ()) = tokio::time::timeout(Duration::from_secs(3), async {
            tokio::join!(runtime::run(client, live.clone(), controls), agent, ui)
        })
        .await
        .unwrap();
        a.unwrap();
        b.unwrap();
    }
}
