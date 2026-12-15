use super::*;
use catch_domain::{InputDelivery, InputOrigin};
use std::sync::Mutex;

#[tokio::test(flavor = "current_thread")]
async fn v1_success_and_unrecognized_metadata_never_invent_a_native_binding() {
    let received = Arc::new(Mutex::new(Vec::new()));
    let capture = received.clone();
    let (chats, live, controls, changed) = setup_with(Some("s"), move |chats| {
        chats.with_input_receipts(move |r| capture.lock().unwrap().push(r))
    });
    assert!(chats.prompt("runtime-1", "PRIVATE_BODY").is_err());
    assert!(received.lock().unwrap().is_empty());
    let (client, server) = Channel::duplex();
    let agent = Agent
        .v1()
        .on_receive_request(
            async |r: InitializeRequest, responder, _| responder.respond(initialize(r)),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async |_: LoadSessionRequest, responder, _| responder.respond(LoadSessionResponse::new()),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async |r: PromptRequest, responder, _| {
                assert_eq!(r.prompt[0], ContentBlock::Text(TextContent::new("PRIVATE_BODY")));
                responder.respond(PromptResponse::new(StopReason::EndTurn).meta(serde_json::from_value::<
                    serde_json::Map<String, Value>,
                >(
                    json!({"sourceInputId":"invented"}),
                )?))
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_to(server);
    let ui = async {
        until(&live, &changed, |s| s.phase == ChatPhase::Ready).await;
        chats.prompt("runtime-1", "PRIVATE_BODY").unwrap();
        until(&live, &changed, |s| s.phase == ChatPhase::Ready).await;
        chats.prompt_automated("runtime-1", "PRIVATE_BODY").unwrap();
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
    let receipts = received.lock().unwrap();
    assert_eq!(receipts.len(), 2);
    assert_ne!(receipts[0].submission_id, receipts[1].submission_id);
    assert_eq!(receipts[0].origin, InputOrigin::Interactive);
    assert_eq!(receipts[1].origin, InputOrigin::Automated);
    assert!(receipts.iter().all(|r| r.delivery == InputDelivery::Unconfirmed && r.source_input_id.is_none()));
    assert!(!serde_json::to_string(&*receipts).unwrap().contains("PRIVATE_BODY"));
}
