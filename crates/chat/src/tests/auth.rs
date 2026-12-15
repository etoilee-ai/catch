use super::*;

#[tokio::test(flavor = "current_thread")]
async fn an_agent_authentication_error_has_a_structured_recovery_state() {
    let (_chats, live, controls, _) = setup(Some("source-session"));
    let (client, server) = Channel::duplex();
    let agent = Agent
        .v1()
        .on_receive_request(
            async |request: InitializeRequest, responder, _cx| responder.respond(initialize(request)),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async |_request: LoadSessionRequest, responder, _cx| {
                responder.respond_with_error(agent_client_protocol::Error::auth_required())
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_to(server);
    let (result, _) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(runtime::run(client, live.clone(), controls), agent)
    })
    .await
    .expect("the agent returned a typed authentication error");
    assert!(result.is_err());
    assert!(live.snapshot().auth_required);
    assert!(live.summary().auth_required);
    let failure = serde_json::to_value(catch_domain::ChatFailure::from(result.unwrap_err())).unwrap();
    assert_eq!(
        failure["reason"]["code"], "startup_failed",
        "docs/testing.md: startup failures retain a typed cause"
    );
    assert_eq!(failure["reason"]["reason"], "authentication");
    assert_eq!(failure["reason"]["stage"], "session");
}
