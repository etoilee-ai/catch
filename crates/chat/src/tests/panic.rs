//! A defect in Catch's own chat code ends that conversation as failed and still stops its agent.

use std::panic::AssertUnwindSafe;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use agent_client_protocol::AcpAgentConfig;
use catch_domain::shutdown::ShutdownError;
use catch_domain::{ChatFailure, ChatIssue, ChatRunEnd, ChatRunEvent};

use super::*;

const PANICKED: ChatFailure = ChatFailure::ChatIssue { reason: ChatIssue::RuntimePanicked };

#[cfg(unix)]
const SEND_UPDATE: &str = r#"printf '%s\n' "$CATCH_PANIC_UPDATE""#;
#[cfg(windows)]
const SEND_UPDATE: &str = "[Console]::Out.WriteLine($env:CATCH_PANIC_UPDATE); [Console]::Out.Flush()";

/// An agent that records its process id, does `then` and ignores stdin EOF, so only Catch killing
/// its group or job ends it.
fn agent(marker: &Path, then: &str) -> AcpAgentConfig {
    let update = json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "s",
        "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "working"}}}});
    #[cfg(unix)]
    let config = AcpAgentConfig::new("/bin/sh").args([
        "-c".to_owned(),
        format!(r#"printf '%s' "$$" > "$CATCH_PANIC_MARKER"; {then}; exec sleep 60"#),
    ]);
    #[cfg(windows)]
    let config = AcpAgentConfig::new("powershell.exe").args([
        "-NoProfile".to_owned(),
        "-NonInteractive".to_owned(),
        "-Command".to_owned(),
        format!(
            "[System.IO.File]::WriteAllText($env:CATCH_PANIC_MARKER, [string]$PID); {then}; Start-Sleep -Seconds 60"
        ),
    ]);
    config
        .env("CATCH_PANIC_MARKER", marker.to_string_lossy().into_owned())
        .env("CATCH_PANIC_UPDATE", update.to_string())
}

/// The conversation with its UI notification replaced by one that panics the first time it runs,
/// and the slot's control channel, kept open as an open slot keeps it.
fn panicking_once(chats: &Chats, live: Arc<Live>) -> (Arc<Live>, Arc<AtomicBool>, impl Sized) {
    let Slot { control, live: _ } = chats.slots.lock().unwrap().remove("runtime-1").unwrap();
    let armed = Arc::new(AtomicBool::new(true));
    let changed = armed.clone();
    let live = Arc::new(Live {
        changed: Arc::new(move || assert!(!changed.swap(false, Ordering::SeqCst), "injected panic")),
        ..Arc::into_inner(live).expect("only this test holds the conversation")
    });
    (live, armed, control)
}

/// Starts `live` on an agent that does `then`, waits until the conversation ended and checks that
/// the agent was then killed and its exit confirmed. Returns how the conversation ended.
fn run_until_the_agent_is_gone(
    chats: &Chats,
    live: &Arc<Live>,
    controls: mpsc::UnboundedReceiver<Control>,
    then: &str,
) -> ChatSnapshot {
    let dir = tempfile::tempdir().unwrap();
    let marker = dir.path().join("started");
    let work = chats.shutdown.admit().unwrap();
    runtime::start(agent(&marker, then), live.clone(), controls, chats.stopping.subscribe(), work).unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    let ended = loop {
        let view = live.summary();
        if inactive(&view.phase) || Instant::now() >= deadline {
            break view;
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    assert_eq!(ended.phase, ChatPhase::Failed, "the UI learns that the conversation ended");
    // The agent wrote its marker before anything that could end the conversation.
    let pid = std::fs::read_to_string(&marker).expect("the agent started");
    chats
        .request_shutdown()
        .wait(Instant::now() + Duration::from_secs(10))
        .expect("the agent was killed and its exit confirmed (docs/adr/0006-native-chat.md)");
    #[cfg(unix)]
    assert_eq!(
        nix::sys::signal::killpg(nix::unistd::Pid::from_raw(pid.parse().unwrap()), None),
        Err(nix::errno::Errno::ESRCH),
        "no process of the agent's group is left"
    );
    #[cfg(windows)]
    let _ = pid;
    ended
}

#[test]
fn a_panic_with_the_state_locked_fails_the_chat_and_still_kills_and_waits_for_the_agent() {
    let (chats, live, controls, _) = setup(None);
    live.edit(|state| state.panic_on_update = true);
    let ended = run_until_the_agent_is_gone(&chats, &live, controls, SEND_UPDATE);
    assert_eq!(ended.error, Some(PANICKED));
}

#[test]
fn a_panic_outside_the_state_lock_fails_the_chat_and_still_kills_and_waits_for_the_agent() {
    let (chats, live, controls, _) = setup(None);
    // The UI notification runs on the chat thread after the agent's update, with no lock held.
    let (live, armed, _control) = panicking_once(&chats, live);
    let ended = run_until_the_agent_is_gone(&chats, &live, controls, SEND_UPDATE);
    assert_eq!(ended.error, Some(PANICKED));
    assert!(!armed.load(Ordering::SeqCst), "the panic was injected");
}

#[cfg(unix)]
#[test]
fn a_panic_while_reporting_an_ended_connection_still_kills_and_waits_for_the_agent() {
    let (chats, live, controls, _) = setup(None);
    // The first notification is the one that reports the closed connection, before cleanup.
    let (live, armed, _control) = panicking_once(&chats, live);
    let ended = run_until_the_agent_is_gone(&chats, &live, controls, "exec 1>&-");
    assert!(ended.error.is_some_and(|error| error != PANICKED), "the agent's failure is kept");
    assert!(!armed.load(Ordering::SeqCst), "the panic was injected");
}

#[test]
fn a_panic_outside_the_protocol_fails_the_chat_and_leaves_exit_unconfirmed_without_blocking_quit() {
    let (chats, live, controls, _) = setup(None);
    // Stopping before the worker runs: the chat thread closes the conversation, and the UI
    // notification of that panics outside the protocol.
    let (live, _, _control) = panicking_once(&chats, live);
    let work = chats.shutdown.admit().unwrap();
    let shutdown = chats.request_shutdown();
    let config = AcpAgentConfig::new("a-program-that-must-not-be-spawned");
    runtime::start(config, live.clone(), controls, chats.stopping.subscribe(), work).unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while live.summary().error.is_none() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    let ended = live.summary();
    assert_eq!((ended.phase, ended.error), (ChatPhase::Failed, Some(PANICKED)));
    let waited = Instant::now();
    assert_eq!(
        shutdown.wait(Instant::now() + Duration::from_secs(10)),
        Err(ShutdownError::Unconfirmed),
        "an unwound worker never certifies an exit (docs/adr/0006-native-chat.md)"
    );
    assert!(waited.elapsed() < Duration::from_secs(5), "quitting can go on without that worker");
}

#[tokio::test(flavor = "current_thread")]
async fn a_panic_while_a_call_holds_the_chat_locks_fails_that_chat_and_later_calls_still_answer() {
    let (chats, live, _controls, _) = setup_with(Some("session"), |chats| {
        // Handing a turn to the writer runs with the slots and the conversation's state locked.
        chats.with_runs(|event| {
            assert!(!matches!(event, ChatRunEvent::Started { .. }), "injected panic");
            true
        })
    });
    live.edit(|state| state.view.phase = ChatPhase::Ready);
    let sent = std::panic::catch_unwind(AssertUnwindSafe(|| chats.prompt("runtime-1", "work")));
    assert!(sent.is_err(), "the injected panic reached the caller");

    let [listed] = chats.list().try_into().expect("the conversation is still listed");
    assert_eq!(listed.phase, ChatPhase::Failed, "a half-applied edit ends the conversation");
    assert_eq!(listed.error, Some(PANICKED));
    assert_eq!(chats.snapshot("runtime-1").unwrap().error, Some(PANICKED));
    assert!(matches!(chats.prompt("runtime-1", "again"), Err(ChatError::Issue(ChatIssue::NotReady))));
    let [run] = chats.seen_runs().try_into().expect("one turn");
    assert_eq!(run.end, Some(ChatRunEnd::Lost { reason: PANICKED }), "要处理 does not keep it running");
    // The chat thread stops its protocol, so it kills and waits for the agent as closing does.
    let stopped = tokio::time::timeout(
        Duration::from_secs(5),
        crate::process::until_stopped(std::future::pending(), &live, chats.stopping.subscribe()),
    )
    .await
    .expect("the protocol is interrupted");
    assert!(matches!(stopped, Err(ChatError::Issue(ChatIssue::RuntimePanicked))), "{stopped:?}");
    chats.close("runtime-1").unwrap();
}
