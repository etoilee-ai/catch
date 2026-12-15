use super::{setup_with, until};
use crate::runtime;
use agent_client_protocol::{Agent, Channel, v2::schema::*};
use catch_domain::ChatPhase;
use serde_json::json;
use std::time::Duration;

#[tokio::test(flavor = "current_thread")]
async fn replay_requires_its_own_completion_marker_before_the_resume_response() {
    for marker in [None, Some("foreign"), Some("s")] {
        let (chats, live, controls, changed) = setup_with(Some("s"), |c| c);
        live.lock().protocol_v2 = true;
        let (client, server) = Channel::duplex();
        let agent = Agent.v2()
            .on_receive_request(async |r: InitializeRequest, responder, _| responder.respond(super::v2::initialize(r)), agent_client_protocol::on_receive_request!())
            .on_receive_request(async move |r: ResumeSessionRequest, responder, cx| {
                assert!(r.replay_from.is_some());
                cx.send_notification(serde_json::from_value::<UpdateSessionNotification>(json!({"sessionId":"s","update":{"sessionUpdate":"agent_message","messageId":"past","content":[{"type":"text","text":"partial history"}]}}))?)?;
                if let Some(session) = marker { cx.send_notification(UpdateSessionNotification::new(session, SessionUpdate::ReplayComplete(ReplayComplete::new())))?; }
                responder.respond(ResumeSessionResponse::new())
            }, agent_client_protocol::on_receive_request!()).connect_to(server);
        let ui = async {
            let done =
                until(&live, &changed, |v| matches!(v.phase, ChatPhase::Ready | ChatPhase::Failed)).await;
            if marker == Some("s") {
                assert_eq!(done.phase, ChatPhase::Ready);
                assert_eq!(done.entries[0].text, "partial history");
                chats.close("runtime-1").unwrap();
            } else {
                assert_eq!(done.phase, ChatPhase::Failed);
                assert!(format!("{:?}", done.error).contains("replay"));
            }
        };
        let (result, agent, ()) = tokio::time::timeout(Duration::from_secs(3), async {
            tokio::join!(runtime::run(client, live.clone(), controls), agent, ui)
        })
        .await
        .unwrap();
        assert_eq!(result.is_ok(), marker == Some("s"));
        agent.unwrap();
    }
}
