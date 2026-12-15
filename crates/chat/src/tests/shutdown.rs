use super::*;
use catch_domain::shutdown::ShutdownError::{Stopping, Unconfirmed};
use std::time::Instant;

#[test]
fn shutdown_refuses_messages_permissions_and_opening_even_after_a_slot_is_removed() {
    let (chats, live, _controls, _) = setup(None);
    let (_, adapters) = crate::test_support::chats(HostEnv::default(), Path::new(""));
    live.edit(|state| state.view.phase = ChatPhase::Ready);
    let work = chats.shutdown.admit().unwrap();
    chats.close("runtime-1").unwrap();
    let shutdown = chats.request_shutdown();
    assert_eq!(shutdown.wait(Instant::now()), Err(Unconfirmed), "closing a slot is not process exit");
    assert!(matches!(
        chats.start(&adapters, "codex", "/missing", None, None, None),
        Err(ChatError::Shutdown(Stopping))
    ));
    assert!(chats.capabilities(&adapters).iter().all(|capability| {
        capability.shutdown == Some(Stopping) && capability.reason.is_none() && !capability.available
    }));
    work.confirm();
    shutdown.wait(Instant::now()).unwrap();

    let (chats, live, _controls, _) = setup(None);
    live.edit(|state| state.view.phase = ChatPhase::Ready);
    chats.request_shutdown();
    assert!(matches!(chats.prompt("runtime-1", "continue"), Err(ChatError::Shutdown(Stopping))));
    assert!(matches!(chats.respond("runtime-1", "permission", "{}"), Err(ChatError::Shutdown(Stopping))));
    assert_eq!(live.snapshot().turn, 0);
}

#[test]
fn an_agent_that_ignores_initialization_and_eof_is_killed_and_waited_before_confirmation() {
    let dir = tempfile::tempdir().unwrap();
    let marker = dir.path().join("started");
    #[cfg(unix)]
    let config = agent_client_protocol::AcpAgentConfig::new("/bin/sh")
        .args(["-c", "printf started > \"$CATCH_SHUTDOWN_MARKER\"; exec sleep 60"]);
    #[cfg(windows)]
    let config = agent_client_protocol::AcpAgentConfig::new("powershell.exe").args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "[System.IO.File]::WriteAllText($env:CATCH_SHUTDOWN_MARKER, 'started'); Start-Sleep -Seconds 60",
    ]);
    let config = config.env("CATCH_SHUTDOWN_MARKER", marker.to_string_lossy().into_owned());
    let (chats, live, controls, _) = setup(None);
    let work = chats.shutdown.admit().unwrap();
    runtime::start(config, live.clone(), controls, chats.stopping.subscribe(), work).unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while !marker.exists() {
        assert!(Instant::now() < deadline, "fake agent started");
        std::thread::sleep(Duration::from_millis(10));
    }
    let shutdown = chats.request_shutdown();
    assert_eq!(shutdown.wait(Instant::now()), Err(Unconfirmed), "requesting stop is not exit");
    shutdown.wait(Instant::now() + Duration::from_secs(10)).expect("EOF-ignoring agent has exited");
    assert_eq!(live.snapshot().phase, ChatPhase::Closed);
}

#[tokio::test(flavor = "current_thread")]
async fn stopping_before_a_worker_runs_never_spawns_its_configured_process() {
    let (chats, live, controls, _) = setup(None);
    let work = chats.shutdown.admit().unwrap();
    let shutdown = chats.request_shutdown();
    let result = crate::process::run(
        agent_client_protocol::AcpAgentConfig::new("a-program-that-must-not-be-spawned"),
        live.clone(),
        controls,
        chats.stopping.subscribe(),
        work,
    )
    .await;
    assert!(result.is_ok(), "there is no attempted spawn or executable-not-found error");
    shutdown.wait(Instant::now()).unwrap();
    assert_eq!(live.snapshot().phase, ChatPhase::Closed);
}

#[cfg(unix)]
#[test]
fn shutdown_confirms_descendants_after_their_group_leader_has_exited() {
    let dir = tempfile::tempdir().unwrap();
    let mut active = Vec::new();
    for index in 0..4 {
        let marker = dir.path().join(format!("started-{index}"));
        let config = agent_client_protocol::AcpAgentConfig::new("/bin/sh")
            .args([
                "-c",
                r#"sleep 60 & sleep 60 & printf '%s' "$$" > "$CATCH_SHUTDOWN_MARKER"; exec /usr/bin/true"#,
            ])
            .env("CATCH_SHUTDOWN_MARKER", marker.to_string_lossy().into_owned());
        let (chats, live, controls, _) = setup(None);
        let work = chats.shutdown.admit().unwrap();
        runtime::start(config, live, controls, chats.stopping.subscribe(), work).unwrap();
        active.push((chats, marker));
    }
    let deadline = Instant::now() + Duration::from_secs(10);
    let groups: Vec<_> = active
        .iter()
        .map(|(_, marker)| {
            loop {
                if let Ok(pid) = std::fs::read_to_string(marker)
                    && let Ok(pid) = pid.parse::<i32>()
                {
                    break nix::unistd::Pid::from_raw(pid);
                }
                assert!(Instant::now() < deadline, "fake agent created its own process group");
                std::thread::sleep(Duration::from_millis(10));
            }
        })
        .collect();
    let shutdowns: Vec<_> = active.iter().map(|(chats, _)| chats.request_shutdown()).collect();
    let deadline = Instant::now() + Duration::from_secs(10);
    for (shutdown, group) in shutdowns.iter().zip(groups) {
        shutdown.wait(deadline).expect("the leader and its remaining descendants exited");
        assert_eq!(nix::sys::signal::killpg(group, None), Err(nix::errno::Errno::ESRCH));
    }
}

#[cfg(unix)]
#[test]
fn stderr_after_protocol_termination_is_reported_during_process_cleanup() {
    let config = agent_client_protocol::AcpAgentConfig::new("/bin/sh")
        .args(["-c", "exec 1>&-; sleep 0.05; printf 'late shutdown diagnostic' >&2; exec sleep 60"]);
    let (chats, live, controls, _) = setup(None);
    let work = chats.shutdown.admit().unwrap();
    runtime::start(config, live.clone(), controls, chats.stopping.subscribe(), work).unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    let observed = loop {
        let view = live.summary();
        if view.phase == ChatPhase::Failed
            && view.error.is_some_and(|error| error.to_string().contains("late shutdown diagnostic"))
        {
            break true;
        }
        if Instant::now() >= deadline {
            break false;
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    chats.request_shutdown().wait(Instant::now() + Duration::from_secs(10)).unwrap();
    assert!(observed, "the failed conversation retains late child stderr");
}

#[tokio::test(flavor = "current_thread")]
async fn shutdown_interrupts_a_prompt_waiting_for_permission_without_waiting_for_the_agent() {
    let (chats, live, controls, changed) = setup(None);
    let stopping = chats.stopping.subscribe();
    let (client, server) = Channel::duplex();
    let agent = Agent
        .v1()
        .on_receive_request(
            async |request: InitializeRequest, responder, _cx| responder.respond(initialize(request)),
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async |_request: NewSessionRequest, responder, _cx| {
                responder.respond(NewSessionResponse::new("session"))
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async |request: PromptRequest, responder, cx| {
                let work = cx.clone();
                cx.spawn(async move {
                    let _responder = responder;
                    let request: RequestPermissionRequest = serde_json::from_value(json!({
                        "sessionId":request.session_id,"toolCall":{"toolCallId":"write","title":"Write"},
                        "options":[{"optionId":"once","name":"Allow","kind":"allow_once"}]
                    }))?;
                    let _ = work.send_request(request).block_task().await;
                    std::future::pending::<agent_client_protocol::Result<()>>().await
                })
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_to(server);
    let client = crate::process::until_stopped(runtime::run(client, live.clone(), controls), &live, stopping);
    let ui = async {
        until(&live, &changed, |state| state.phase == ChatPhase::Ready).await;
        chats.prompt("runtime-1", "write").unwrap();
        until(&live, &changed, |state| !state.requests.is_empty()).await;
        chats.request_shutdown();
    };
    // The fake peer deliberately never finishes its prompt. Only our side must finish.
    tokio::time::timeout(Duration::from_secs(5), async {
        tokio::select! {
            () = async { let _ = agent.await; std::future::pending::<()>().await } => unreachable!(),
            (result, ()) = async { tokio::join!(client, ui) } => result.unwrap(),
        }
    })
    .await
    .expect("shutdown does not wait for agent or human response");
    assert_eq!(live.snapshot().phase, ChatPhase::Closed);
    assert!(live.snapshot().requests.is_empty());
}

#[tokio::test(flavor = "current_thread")]
async fn a_missing_executable_does_not_block_updates_when_no_child_was_created() {
    let (chats, live, controls, _) = setup(None);
    let work = chats.shutdown.admit().unwrap();
    let result = crate::process::run(
        agent_client_protocol::AcpAgentConfig::new("a-program-that-cannot-be-spawned"),
        live,
        controls,
        chats.stopping.subscribe(),
        work,
    )
    .await;
    assert!(result.is_err());
    let shutdown = chats.request_shutdown();
    shutdown.wait(Instant::now()).expect("OS spawn failed before returning a child");
}

#[test]
fn quitting_counts_running_turns_and_agents_waiting_for_the_user_only() {
    let (chats, live, _controls, _) = setup(Some("session"));
    let count = || chats.interrupted_by_quit();
    for phase in [ChatPhase::Connecting, ChatPhase::Ready, ChatPhase::Cancelling, ChatPhase::Closed] {
        live.edit(|state| state.view.phase = phase.clone());
        assert_eq!(count(), 0, "{phase:?} loses no turn");
    }
    live.edit(|state| state.view.phase = ChatPhase::Running);
    assert_eq!(count(), 1);

    live.edit(|state| state.view.phase = ChatPhase::Ready);
    let _answer = live.request(catch_domain::ChatRequest {
        id: String::new(),
        kind: "permission".into(),
        title: "Run tests?".into(),
        choices: Vec::new(),
        schema: None,
    });
    assert_eq!(count(), 1, "an agent waiting for an answer cannot go on without the user");
}

#[test]
fn update_asks_before_interrupting_and_declining_keeps_admission_open() {
    let (chats, live, _controls, _) = setup(Some("session"));
    live.edit(|state| state.view.phase = ChatPhase::Running);
    assert_eq!(chats.request_update_shutdown(false).err(), Some(1));
    chats.ensure_running().expect("asking must not stop work");
    live.edit(|state| state.view.phase = ChatPhase::Ready);
    let _answer = live.request(catch_domain::ChatRequest {
        id: String::new(),
        kind: "permission".into(),
        title: "Run tests?".into(),
        choices: Vec::new(),
        schema: None,
    });
    assert_eq!(chats.request_update_shutdown(false).err(), Some(1));
    chats.request_update_shutdown(true).expect("explicit consent can interrupt");
    assert!(matches!(chats.ensure_running(), Err(ChatError::Shutdown(Stopping))));
}

#[test]
fn idle_update_closes_admission_and_waits_for_the_same_workers_on_retry() {
    let (chats, live, _controls, _) = setup(None);
    live.edit(|state| state.view.phase = ChatPhase::Ready);
    let work = chats.shutdown.admit().unwrap();
    let shutdown = chats.request_update_shutdown(false).expect("idle work needs no question");
    assert!(matches!(chats.prompt("runtime-1", "late prompt"), Err(ChatError::Shutdown(Stopping))));
    assert_eq!(shutdown.wait(Instant::now()), Err(Unconfirmed));
    let retry = chats.request_update_shutdown(true).unwrap();
    assert!(Arc::ptr_eq(&shutdown, &retry));
    work.confirm();
    retry.wait(Instant::now()).unwrap();
}

#[test]
fn submitted_handoffs_need_consent_while_connecting_but_history_loading_does_not() {
    let (chats, live, _controls, _) = setup(None);
    live.edit(|state| state.initial_prompt = Some("submitted handoff".into()));
    assert_eq!(chats.interrupted_by_quit(), 1);
    assert_eq!(chats.request_update_shutdown(false).err(), Some(1));
    chats.ensure_running().expect("asking leaves the submitted handoff running");
    live.edit(|state| state.initial_prompt = None);
    assert_eq!(chats.interrupted_by_quit(), 0);
    chats.request_update_shutdown(false).expect("loading history alone needs no consent");
}

#[test]
fn starting_a_submitted_prompt_keeps_it_counted_until_its_turn_ends() {
    let (chats, live, _controls, _) = setup(None);
    live.edit(|state| state.initial_prompt = Some("submitted handoff".into()));
    assert_eq!(chats.interrupted_by_quit(), 1);
    assert_eq!(
        live.edit(crate::state::State::begin_initial_prompt).unwrap().as_deref(),
        Some("submitted handoff")
    );
    assert_eq!(chats.interrupted_by_quit(), 1, "taking the text must leave no idle phase");
    assert_eq!(live.snapshot().phase, ChatPhase::Running);
    assert_eq!(live.snapshot().turn, 1);
    assert!(live.edit(crate::state::State::begin_initial_prompt).unwrap().is_none());
    assert_eq!(live.snapshot().turn, 1, "the submitted first prompt is consumed only once");
    live.edit(|state| state.view.phase = ChatPhase::Ready);
    assert_eq!(chats.interrupted_by_quit(), 0);
}

#[test]
fn observed_foreground_work_is_counted_while_restoring_a_conversation() {
    let (chats, live, _controls, _) = setup(Some("session"));
    live.edit(|state| state.observing_foreground = true);
    assert_eq!(chats.request_update_shutdown(false).err(), Some(1));
    chats.ensure_running().expect("an observed live turn keeps running until consent");
}
