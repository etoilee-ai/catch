use super::*;

#[tokio::test(flavor = "current_thread")]
async fn a_reopen_unsupported_by_the_adapter_has_a_typed_failure() {
    let (_chats, live, controls, _) = setup(Some("source-session"));
    let (client, server) = Channel::duplex();
    let agent = Agent
        .v1()
        .on_receive_request(
            async |_: InitializeRequest, responder, _cx| {
                responder.respond(InitializeResponse::new(ProtocolVersion::V1))
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_to(server);
    tokio::time::timeout(Duration::from_secs(5), async {
        let _ = tokio::join!(runtime::run(client, live.clone(), controls), agent);
    })
    .await
    .expect("the unsupported reopen ends the connection");
    let view = live.snapshot();
    assert_eq!(view.phase, ChatPhase::Failed);
    assert_eq!(
        view.error,
        Some(ChatFailure::ChatIssue { reason: catch_domain::ChatIssue::ReopenUnsupported })
    );
}

#[tokio::test(flavor = "current_thread")]
async fn codex_active_writer_blocks_resuming_without_failing_a_turn() {
    let (chats, live, controls, _) = setup(Some("source-session"));
    let codex = catch_adapter_codex::adapter(&HostEnv::default()).setup.chat.unwrap();
    live.edit(|state| {
        state.view.agent = "codex".into();
        state.occupied_reason = codex.occupied_reason;
    });
    let (client, server) = Channel::duplex();
    let agent = Agent
        .v1()
        .on_receive_request(
            async |request: InitializeRequest, responder, _cx| responder.respond(initialize(request)),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async |request: LoadSessionRequest, responder, _cx| {
                responder.respond_with_error(agent_client_protocol::Error::invalid_request().data(json!({
                    "reason": "thread_active_writer",
                    "threadId": request.session_id,
                })))
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_to(server);
    let (result, _) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(runtime::run(client, live.clone(), controls), agent)
    })
    .await
    .expect("the Codex adapter returned the active writer error");
    result.unwrap();
    assert_eq!(live.snapshot().phase, ChatPhase::Occupied);
    live.fail(ChatError::Message("Adapter exited during shutdown".into()));
    let [view]: [ChatSnapshot; 1] = chats.list().try_into().expect("one connection");
    assert_eq!(view.phase, ChatPhase::Occupied);
    assert_eq!(view.turn, 0);
    assert!(view.error.unwrap().to_string().contains("thread_active_writer"));
    let slots = chats.slots.lock().unwrap();
    assert!(check_slots(&slots, "codex", Some("source-session")).unwrap().is_none());
}
