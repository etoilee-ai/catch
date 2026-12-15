//! Exercise retry admission and cleanup through the real process owner, without an agent login.

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use agent_client_protocol::AcpAgentConfig;
use catch_domain::ChatPhase;

fn config(root: &Path, mode: &str, options: &str) -> AcpAgentConfig {
    #[cfg(unix)]
    let config = AcpAgentConfig::new("/bin/sh").arg(root.join("agent.sh").to_string_lossy());
    #[cfg(windows)]
    let config = AcpAgentConfig::new("powershell.exe").args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        &root.join("agent.ps1").to_string_lossy(),
    ]);
    config
        .env("CATCH_TEST_STARTUP_MODE", mode)
        .env("CATCH_TEST_STARTUP_LOG", root.join("attempts").to_string_lossy())
        .env("CATCH_TEST_STARTUP_PID", root.join("first-pid").to_string_lossy())
        .env("NODE_OPTIONS", options)
}

fn scripts(root: &Path) {
    #[cfg(unix)]
    std::fs::write(root.join("agent.sh"), r#"
printf '%s\n' "$NODE_OPTIONS" >> "$CATCH_TEST_STARTUP_LOG"
if [ "$CATCH_TEST_STARTUP_MODE" = both-exit ]; then
    if [ -n "$NODE_OPTIONS" ]; then printf 'original preload diagnostic' >&2; else printf 'isolated startup diagnostic' >&2; fi
    exit 1
fi
if [ "$CATCH_TEST_STARTUP_MODE" = poison ] && [ -n "$NODE_OPTIONS" ]; then
    printf '%s' "$$" > "$CATCH_TEST_STARTUP_PID"
    sleep 60 </dev/null >/dev/null 2>&1 &
    exit 1
fi
while IFS= read -r line; do
    id=${line#*\"id\":}; id=${id%%,*}; id=${id%%\}*}
    case "$line" in
        *'"initialize"'*)
            if [ "$CATCH_TEST_STARTUP_MODE" = malformed ]; then
                printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":2}}\n' "$id"; continue
            fi
            if [ "$CATCH_TEST_STARTUP_MODE" = error ] || [ "$CATCH_TEST_STARTUP_MODE" = auth ]; then
                code=-32603; if [ "$CATCH_TEST_STARTUP_MODE" = auth ]; then code=-32000; fi
                printf '{"jsonrpc":"2.0","id":%s,"error":{"code":%s,"message":"peer error","data":{"reason":"incoming_transport_closed"}}}\n' "$id" "$code"
                continue
            fi
            printf '{"jsonrpc":"2.0","id":%s,"result":%s}\n' "$id" "$CATCH_TEST_STARTUP_INIT"
            ;;
        *'"session/new"'*|*'"session/resume"'*)
            if [ "$CATCH_TEST_STARTUP_MODE" = session-exit ]; then exit 1; fi
            printf '{"jsonrpc":"2.0","id":%s,"result":{"sessionId":"created-session"}}\n' "$id"
            ;;
    esac
done
"#).unwrap();
    #[cfg(windows)]
    std::fs::write(
        root.join("agent.ps1"),
        r#"
[IO.File]::AppendAllText($env:CATCH_TEST_STARTUP_LOG, "$env:NODE_OPTIONS`n")
if ($env:CATCH_TEST_STARTUP_MODE -eq 'both-exit') {
    if ($env:NODE_OPTIONS) { [Console]::Error.Write('original preload diagnostic') } else { [Console]::Error.Write('isolated startup diagnostic') }
    exit 1
}
if ($env:CATCH_TEST_STARTUP_MODE -eq 'poison' -and $env:NODE_OPTIONS) { exit 1 }
while ($null -ne ($line = [Console]::ReadLine())) {
    $request = $line | ConvertFrom-Json
    $reply = @{jsonrpc='2.0'; id=$request.id}
    switch ($request.method) {
        'initialize' {
            if ($env:CATCH_TEST_STARTUP_MODE -eq 'malformed') {
                [Console]::WriteLine((@{jsonrpc='2.0'; id=$request.id; result=@{protocolVersion=2}} | ConvertTo-Json -Compress)); continue
            }
            if ($env:CATCH_TEST_STARTUP_MODE -in 'error', 'auth') {
                $code = if ($env:CATCH_TEST_STARTUP_MODE -eq 'auth') { -32000 } else { -32603 }
                $reply.error = @{code=$code; message='peer error'; data=@{reason='incoming_transport_closed'}}
            } else { $reply.result = $env:CATCH_TEST_STARTUP_INIT | ConvertFrom-Json }
        }
        {$_ -in 'session/new', 'session/resume'} {
            if ($env:CATCH_TEST_STARTUP_MODE -eq 'session-exit') { exit 1 }
            $reply.result = @{sessionId='created-session'}
        }
        default { continue }
    }
    [Console]::WriteLine(($reply | ConvertTo-Json -Depth 20 -Compress))
}
"#,
    )
    .unwrap();
}

async fn exercise(mode: &str, options: &str, v2: bool, expected: &[&str], ready: bool) {
    let root = tempfile::tempdir().unwrap();
    scripts(root.path());
    let init = if v2 {
        r#"{"protocolVersion":2,"info":{"name":"test","version":"1"},"capabilities":{"session":{}}}"#
    } else {
        r#"{"protocolVersion":1,"agentCapabilities":{}}"#
    };
    let primary_mode = if mode == "poison-session-exit" { "poison" } else { mode };
    let primary = config(root.path(), primary_mode, options).env("CATCH_TEST_STARTUP_INIT", init);
    let fallback_mode = match mode {
        "both-exit" => mode,
        "poison-session-exit" => "session-exit",
        _ => "normal",
    };
    let fallback = config(root.path(), fallback_mode, "").env("CATCH_TEST_STARTUP_INIT", init);
    let (chats, live, controls, changed) = crate::tests::setup(None);
    live.edit(|s| s.protocol_v2 = v2);
    let mut work = chats.shutdown.admit().unwrap();
    let completion = work.completion();
    let run = crate::process::run(
        crate::launch::Config { primary, fallback: Some(fallback) },
        live.clone(),
        controls,
        chats.stopping.subscribe(),
        work,
    );
    let watch = async {
        loop {
            let view = live.summary();
            let diagnostic_ready = mode != "both-exit"
                || view.error.as_ref().is_some_and(|e| e.to_string().contains("isolated startup diagnostic"));
            if (view.phase == ChatPhase::Ready || view.phase == ChatPhase::Failed) && diagnostic_ready {
                assert!(!completion.is_confirmed(), "registration covers both attempts and final cleanup");
                #[cfg(unix)]
                if mode == "poison" && view.phase == ChatPhase::Ready {
                    let first_pid =
                        std::fs::read_to_string(root.path().join("first-pid")).unwrap().parse().unwrap();
                    assert_eq!(
                        nix::sys::signal::killpg(nix::unistd::Pid::from_raw(first_pid), None),
                        Err(nix::errno::Errno::ESRCH),
                        "fallback starts only after the first process group is absent"
                    );
                }
                chats.close("runtime-1").unwrap();
                break view;
            }
            changed.notified().await;
        }
    };
    tokio::time::timeout(Duration::from_secs(20), async {
        let (result, view) = tokio::join!(run, watch);
        result.unwrap();
        assert_eq!(view.phase == ChatPhase::Ready, ready, "{view:?}");
        assert_eq!(view.auth_required, mode == "auth");
        if !ready {
            let failure = serde_json::to_value(&view.error).unwrap();
            assert_eq!(failure["reason"]["code"], "startup_failed", "{failure}");
            if mode == "auth" {
                assert_eq!(failure["reason"]["reason"], "authentication");
            } else if mode == "error" {
                assert_eq!(failure["reason"]["reason"], "other", "peer data is not transport provenance");
            }
        }
        if mode == "both-exit" {
            let detail = view.error.unwrap().to_string();
            assert!(detail.contains("original preload diagnostic"), "{detail}");
            assert!(detail.contains("isolated startup diagnostic"), "{detail}");
        } else if mode == "poison-session-exit" {
            assert!(
                !view.error.unwrap().to_string().contains("Original startup attempt"),
                "successful initialization discards prior diagnostics"
            );
        }
    })
    .await
    .unwrap_or_else(|error| {
        panic!("mode={mode} v2={v2}: startup or final failure is bounded (ADR-0006): {error}")
    });
    chats.request_shutdown().wait(Instant::now()).unwrap();
    let attempts = std::fs::read_to_string(root.path().join("attempts")).unwrap();
    assert_eq!(attempts.lines().collect::<Vec<_>>(), expected);
    assert_eq!(live.snapshot().turn, 0, "initialization retry never sends a prompt");
}

#[tokio::test(flavor = "current_thread")]
async fn startup_exit_retries_once_with_isolated_options_on_both_protocols() {
    for v2 in [false, true] {
        exercise("poison", "--require=missing", v2, &["--require=missing", ""], true).await;
    }
}

#[tokio::test(flavor = "current_thread")]
async fn successful_initialization_preserves_runtime_options_for_descendants() {
    for v2 in [false, true] {
        exercise("normal", "--experimental-vm-modules", v2, &["--experimental-vm-modules"], true).await;
    }
}

#[tokio::test(flavor = "current_thread")]
async fn errors_from_the_peer_and_exits_after_initialize_are_never_retried() {
    for v2 in [false, true] {
        for mode in ["error", "auth", "malformed", "session-exit"] {
            exercise(mode, "--experimental-vm-modules", v2, &["--experimental-vm-modules"], false).await;
        }
    }
}

#[tokio::test(flavor = "current_thread")]
async fn a_failed_fallback_never_starts_a_third_process() {
    for v2 in [false, true] {
        exercise("both-exit", "--require=missing", v2, &["--require=missing", ""], false).await;
        exercise("poison-session-exit", "--require=missing", v2, &["--require=missing", ""], false).await;
    }
}

#[tokio::test(flavor = "current_thread")]
async fn close_or_shutdown_during_cleanup_prevents_the_fallback() {
    for shutdown in [false, true] {
        let root = tempfile::tempdir().unwrap();
        scripts(root.path());
        let (chats, live, controls, _) = crate::tests::setup(None);
        let primary = config(root.path(), "poison", "--require=missing");
        let fallback = config(root.path(), "normal", "");
        let mut work = chats.shutdown.admit().unwrap();
        let completion = work.completion();
        let run = crate::process::run(
            crate::launch::Config { primary, fallback: Some(fallback) },
            live.clone(),
            controls,
            chats.stopping.subscribe(),
            work,
        );
        let stop = async {
            while !root.path().join("attempts").exists() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            assert!(!completion.is_confirmed());
            if shutdown {
                chats.request_shutdown();
            } else {
                chats.close("runtime-1").unwrap();
            }
        };
        tokio::time::timeout(Duration::from_secs(20), async {
            let (result, ()) = tokio::join!(run, stop);
            result.unwrap();
        })
        .await
        .unwrap();
        chats.request_shutdown().wait(Instant::now()).unwrap();
        assert!(completion.is_confirmed());
        assert_eq!(live.summary().phase, ChatPhase::Closed);
        assert_eq!(std::fs::read_to_string(root.path().join("attempts")).unwrap(), "--require=missing\n");
    }
}

#[tokio::test(flavor = "current_thread", start_paused = true)]
async fn initialization_timeout_allows_fallback_on_both_protocols() {
    use agent_client_protocol::{Agent, Channel};
    for v2 in [false, true] {
        let (_chats, live, mut controls, _) = crate::tests::setup(None);
        live.edit(|s| s.protocol_v2 = v2);
        let startup = Arc::new(crate::startup::Startup::default());
        let (client, server) = Channel::duplex();
        let peer = async {
            if v2 {
                Agent
                    .v2()
                    .on_receive_request(
                        async |_r: agent_client_protocol::v2::schema::InitializeRequest, _responder, _cx| {
                            std::future::pending::<agent_client_protocol::Result<()>>().await
                        },
                        agent_client_protocol::on_receive_request!(),
                    )
                    .connect_to(server)
                    .await
            } else {
                Agent
                    .v1()
                    .on_receive_request(
                        async |_r: agent_client_protocol::v1::schema::InitializeRequest, _responder, _cx| {
                            std::future::pending::<agent_client_protocol::Result<()>>().await
                        },
                        agent_client_protocol::on_receive_request!(),
                    )
                    .connect_to(server)
                    .await
            }
        };
        let result = tokio::select! {
            result = crate::runtime::run_attempt(client, live, &mut controls, startup.clone()) => result,
            _ = peer => panic!("initialization remains unanswered"),
        };
        assert!(startup.can_retry(), "timeout before initialize is a startup failure (ADR-0006)");
        let failure = serde_json::to_value(catch_domain::ChatFailure::from(result.unwrap_err())).unwrap();
        assert_eq!(failure["reason"]["stage"], "initialize");
        assert_eq!(failure["reason"]["reason"], "timed_out");
    }
}

#[tokio::test(flavor = "current_thread")]
async fn a_broken_output_pipe_before_initialize_allows_fallback() {
    use tokio_util::compat::{TokioAsyncReadCompatExt, TokioAsyncWriteCompatExt};
    for v2 in [false, true] {
        let (_chats, live, mut controls, _) = crate::tests::setup(None);
        live.edit(|s| s.protocol_v2 = v2);
        let startup = Arc::new(crate::startup::Startup::default());
        let (output, no_reader) = tokio::io::duplex(16);
        drop(no_reader);
        let (input, _no_output) = tokio::io::duplex(16);
        let transport = agent_client_protocol::ByteStreams::new(output.compat_write(), input.compat());
        let result = tokio::time::timeout(
            Duration::from_secs(5),
            crate::runtime::run_attempt(transport, live, &mut controls, startup.clone()),
        )
        .await
        .unwrap();
        assert!(startup.can_retry(), "a locally failed initialization write permits fallback: {result:?}");
    }
}

#[tokio::test(flavor = "current_thread")]
async fn shutdown_during_reported_failure_cleanup_finishes_closed() {
    let root = tempfile::tempdir().unwrap();
    scripts(root.path());
    let (chats, live, controls, changed) = crate::tests::setup(None);
    let work = chats.shutdown.admit().unwrap();
    let run = crate::process::run(
        config(root.path(), "both-exit", "poison"),
        live.clone(),
        controls,
        chats.stopping.subscribe(),
        work,
    );
    let stop = async {
        while live.summary().phase != ChatPhase::Failed {
            changed.notified().await;
        }
        chats.request_shutdown();
    };
    tokio::time::timeout(Duration::from_secs(20), async {
        let (result, ()) = tokio::join!(run, stop);
        result.unwrap();
    })
    .await
    .unwrap();
    chats.request_shutdown().wait(Instant::now()).unwrap();
    assert_eq!(
        live.summary().phase,
        ChatPhase::Closed,
        "shutdown during cleanup settles as closed (ADR-0006)"
    );
}

#[tokio::test(flavor = "current_thread")]
async fn a_natural_startup_exit_keeps_its_status_and_both_attempts_after_cleanup() {
    for v2 in [false, true] {
        let root = tempfile::tempdir().unwrap();
        scripts(root.path());
        let (chats, live, controls, _) = crate::tests::setup(None);
        live.edit(|s| s.protocol_v2 = v2);
        let primary = config(root.path(), "both-exit", "poison");
        let fallback = config(root.path(), "both-exit", "");
        crate::process::run(
            crate::launch::Config { primary, fallback: Some(fallback) },
            live.clone(),
            controls,
            chats.stopping.subscribe(),
            chats.shutdown.admit().unwrap(),
        )
        .await
        .unwrap();
        let failure = serde_json::to_value(live.summary().error).unwrap();
        assert_eq!(failure["reason"]["code"], "startup_failed");
        assert_eq!(failure["reason"]["reason"], "transport_closed");
        assert_eq!(failure["reason"]["stage"], "initialize");
        assert!(failure["reason"]["exit_status"].as_str().unwrap().contains('1'), "{failure}");
        let detail = failure["reason"]["detail"].as_str().unwrap();
        assert!(detail.contains("original preload diagnostic"));
        assert!(detail.contains("isolated startup diagnostic"));
        chats.request_shutdown().wait(Instant::now()).unwrap();
    }
}

#[tokio::test(flavor = "current_thread")]
async fn a_spawn_failure_has_a_typed_stage_and_no_invented_exit_status() {
    let root = tempfile::tempdir().unwrap();
    let (chats, live, controls, _) = crate::tests::setup(None);
    let error = crate::process::run(
        AcpAgentConfig::new(root.path().join("missing-agent")),
        live,
        controls,
        chats.stopping.subscribe(),
        chats.shutdown.admit().unwrap(),
    )
    .await
    .unwrap_err();
    let failure = serde_json::to_value(catch_domain::ChatFailure::from(error)).unwrap();
    assert_eq!(failure["reason"]["stage"], "spawn");
    assert_eq!(failure["reason"]["reason"], "spawn_failed");
    assert!(failure["reason"]["exit_status"].is_null());
    chats.request_shutdown().wait(Instant::now()).unwrap();
}
