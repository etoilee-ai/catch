use super::*;

#[tokio::test(flavor = "current_thread")]
async fn an_agent_that_exits_mid_turn_interrupts_it() {
    let (chats, live, controls, changed) = setup_with(None, |chats| chats.with_runs(|_| true));
    let (client, server) = Channel::duplex();
    let exit = Arc::new(Notify::new());
    let exited = exit.clone();
    let agent = Agent
        .v1()
        .on_receive_request(
            async |request: InitializeRequest, responder, _cx| responder.respond(initialize(request)),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async |_request: NewSessionRequest, responder, _cx| {
                responder.respond(NewSessionResponse::new("created-session"))
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async move |_request: PromptRequest, _responder, _cx| {
                exit.notify_one();
                // Never answered: the agent's side goes away first, holding the responder.
                std::future::pending::<agent_client_protocol::Result<()>>().await
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_to(server);
    let ui = async {
        until(&live, &changed, |s| s.phase == ChatPhase::Ready).await;
        chats.prompt("runtime-1", "work").expect("send");
    };
    let (result, (), ()) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(
            runtime::run(client, live.clone(), controls),
            async {
                // The agent's side ends without answering the prompt, as a process that exits does.
                tokio::select! {
                    _ = agent => panic!("the agent stops only when told to"),
                    () = exited.notified() => {}
                }
            },
            ui
        )
    })
    .await
    .expect("the turn ends once the agent is gone");
    let error = result.expect_err("the connection closed");
    assert!(matches!(error, ChatError::Issue(catch_domain::ChatIssue::ConnectionClosed)), "{error:?}");
    // As the process owner does, with the agent's last output added to the failure.
    let mut diagnostics = crate::process_diagnostics::Diagnostics::default();
    diagnostics.push(&live, b"agent panicked");
    diagnostics.fail(&live, error);
    let failure = live.snapshot().error.expect("a failure");
    assert!(failure.to_string().ends_with("agent panicked"), "{failure:?}");
    let [run] = chats.seen_runs().try_into().expect("one turn");
    assert!(
        matches!(run.end, Some(catch_domain::ChatRunEnd::Lost { .. })),
        "a turn whose agent exits is interrupted, not failed: {:?}",
        run.end
    );
}
