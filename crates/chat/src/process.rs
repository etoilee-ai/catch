//! The bundle cannot be replaced until the owned ACP process tree has been waited on.

use std::panic::AssertUnwindSafe;
use std::process::Stdio;
use std::sync::{Arc, Mutex, PoisonError};
use std::task::Poll;
use std::time::Duration;

use agent_client_protocol::{AcpAgentConfig, ByteStreams};
use catch_domain::{ChatIssue, ChatPhase};
use process_wrap::tokio::{CommandWrap, KillOnDrop};
use tokio::io::AsyncReadExt;
use tokio::sync::{mpsc, watch};
use tokio_util::compat::{TokioAsyncReadCompatExt, TokioAsyncWriteCompatExt};

use super::{ChatError, Control, process_diagnostics::Diagnostics, state::Live};
#[cfg(unix)]
use catch_cli_maintenance::process_child::wait_for_group_exit;
use catch_domain::shutdown::Work;

pub(super) const EXIT_GRACE: Duration = Duration::from_secs(1);

pub(super) async fn run(
    config: impl Into<crate::launch::Config>,
    live: Arc<Live>,
    mut controls: mpsc::UnboundedReceiver<Control>,
    stopping: watch::Receiver<bool>,
    mut work: Work,
) -> Result<(), ChatError> {
    let config = config.into();
    let mut attempts = std::iter::once(config.primary).chain(config.fallback).peekable();
    let mut previous: Option<String> = None;
    while let Some(config) = attempts.next() {
        if close_if_stopping(&live, &stopping) {
            break;
        }
        let (returned, deferred) = attempt(
            config,
            live.clone(),
            &mut controls,
            stopping.clone(),
            work,
            attempts.peek().is_some(),
            previous.as_deref(),
        )
        .await?;
        work = returned;
        if close_if_stopping(&live, &stopping)
            || deferred.is_none()
            || live.summary().phase != ChatPhase::Connecting
        {
            break;
        }
        previous = deferred;
        tracing::warn!("agent exited before initialization; retrying with isolated runtime options");
    }
    work.confirm();
    Ok(())
}

fn close_if_stopping(live: &Live, stopping: &watch::Receiver<bool>) -> bool {
    if !*stopping.borrow() {
        return false;
    }
    live.edit(|state| {
        state.pending.clear();
        state.view.phase = ChatPhase::Closed;
    });
    true
}

async fn attempt(
    config: AcpAgentConfig,
    live: Arc<Live>,
    controls: &mut mpsc::UnboundedReceiver<Control>,
    stopping: watch::Receiver<bool>,
    work: Work,
    may_retry: bool,
    previous: Option<&str>,
) -> Result<(Work, Option<String>), ChatError> {
    let mut command = CommandWrap::with_new(config.command(), |command| {
        command.args(config.arguments()).envs(config.environment());
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    });
    command.wrap(KillOnDrop);
    #[cfg(unix)]
    command.wrap(process_wrap::tokio::ProcessGroup::leader());
    #[cfg(windows)]
    {
        command.wrap(process_wrap::tokio::CreationFlags(windows::Win32::System::Threading::CREATE_NO_WINDOW));
        command.wrap(process_wrap::tokio::JobObject);
    }
    let (mut child, work) =
        catch_cli_maintenance::process_child::spawn(&mut command, work).map_err(|error| {
            let detail = previous.map_or_else(
                || error.to_string(),
                |previous| super::process_diagnostics::joined(previous, &error.to_string()),
            );
            crate::startup::failure(
                catch_domain::ChatStartupStage::Spawn,
                catch_domain::ChatStartupReason::SpawnFailed,
                &detail,
            )
        })?;
    #[cfg(unix)]
    let group =
        nix::unistd::Pid::from_raw(i32::try_from(child.id().expect("child PID")).expect("PID fits i32"));
    let stdin = child.stdin().take().expect("piped stdin");
    let stdout = child.stdout().take().expect("piped stdout");
    let mut stderr = child.stderr().take().expect("piped stderr");
    let diagnostics = Arc::new(Mutex::new(Diagnostics::default()));
    let captured = diagnostics.clone();
    let updated = live.clone();
    let drain = tokio::spawn(async move {
        let mut buffer = [0; 4096];
        while let Ok(read) = stderr.read(&mut buffer).await {
            if read == 0 {
                break;
            }
            captured.lock().unwrap_or_else(PoisonError::into_inner).push(&updated, &buffer[..read]);
        }
    });
    // Dropping the protocol closes both pipes. Shutdown does not wait for a prompt or permission.
    let startup = Arc::new(crate::startup::Startup::default());
    let protocol = super::runtime::run_attempt(
        ByteStreams::new(stdin.compat_write(), stdout.compat()),
        live.clone(),
        controls,
        startup.clone(),
    );
    let result = until_stopped(panic_as_failure(protocol), &live, stopping.clone()).await;
    let retry = may_retry
        && matches!(&result, Err(ChatError::Issue(ChatIssue::StartupFailed { .. })))
        && startup.can_retry()
        && !*stopping.borrow()
        && live.summary().phase == ChatPhase::Connecting;
    if !startup.is_initialized()
        && let Some(previous) = previous
    {
        diagnostics.lock().unwrap_or_else(PoisonError::into_inner).remember(previous);
    }
    let (report, deferred) = if retry { (Ok(()), result.err()) } else { (result, None) };
    let cleanup = finish(report, &live, &diagnostics, async {
        // Give stdin EOF a short grace period, then terminate only the group/job we created.
        tokio::time::sleep(EXIT_GRACE).await;
        let _ = child.start_kill();
        // Wait exactly once. The caller's deadline can refuse installation while this keeps waiting;
        // cancelling a wait and treating a later cached leader status as tree exit is unsafe.
        let exited = child.wait().await;
        if let Ok(status) = exited {
            diagnostics.lock().unwrap_or_else(PoisonError::into_inner).exited(&live, status);
        }
        drain.abort();
        let _ = drain.await;
        if let Err(error) = exited {
            return Err(ChatError::Message(format!("Could not confirm the agent stopped: {error}")));
        }
        #[cfg(unix)]
        wait_for_group_exit(
            || nix::sys::signal::killpg(group, None),
            |error| {
                diagnostics
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .process_failed(&live, group_error(error));
            },
        )
        .await?;
        drop(child);
        Ok(())
    })
    .await;
    let deferred =
        deferred.map(|error| diagnostics.lock().unwrap_or_else(PoisonError::into_inner).deferred(&error));
    if let Err(error) = cleanup {
        return Err(match (deferred, previous.filter(|_| !startup.is_initialized())) {
            (Some(previous), _) => ChatError::Message(format!("{previous}\nProcess cleanup:\n{error}")),
            (None, Some(previous)) => {
                ChatError::Message(super::process_diagnostics::joined(previous, &error.to_string()))
            }
            (None, None) => error,
        });
    }
    Ok((work, deferred))
}

async fn finish(
    result: Result<(), ChatError>,
    live: &Live,
    diagnostics: &Mutex<Diagnostics>,
    cleanup: impl std::future::Future<Output = Result<(), ChatError>>,
) -> Result<(), ChatError> {
    // A dead protocol must stop accepting input even when process cleanup cannot yet finish. The
    // report runs the app's callbacks, and a panic in one must not skip stopping the agent: the
    // conversation has already ended by then, or ends when its state is next locked.
    if let Err(error) = result {
        let report = || diagnostics.lock().unwrap_or_else(PoisonError::into_inner).fail(live, error);
        let _ = std::panic::catch_unwind(AssertUnwindSafe(report));
    }
    cleanup.await
}

#[cfg(unix)]
fn group_error(error: nix::errno::Errno) -> ChatError {
    ChatError::Message(format!("Could not confirm the agent group stopped: {error}"))
}

/// A panic in Catch's protocol code becomes this conversation's failure here, so the cleanup in `run`
/// still kills the agent's group or job and confirms its exit; unwinding past it would drop the
/// child without a wait. The panic hook has already written `runtime.panic` to the runtime log.
async fn panic_as_failure(
    protocol: impl std::future::Future<Output = Result<(), ChatError>>,
) -> Result<(), ChatError> {
    let mut protocol = std::pin::pin!(protocol);
    // The protocol is never polled again after a panic, and the conversation's state it may have
    // held recovers through `Live::lock`.
    std::future::poll_fn(|cx| {
        std::panic::catch_unwind(AssertUnwindSafe(|| protocol.as_mut().poll(cx)))
            .unwrap_or_else(|_| Poll::Ready(Err(ChatIssue::RuntimePanicked.into())))
    })
    .await
}

/// The protocol future may be waiting on initialization, a prompt or a human indefinitely. A panic
/// that interrupted an edit of the conversation on any thread ends it (`Live::lock`) and stops the
/// protocol here, so the agent is stopped as on close.
pub(super) async fn until_stopped(
    protocol: impl std::future::Future<Output = Result<(), ChatError>>,
    live: &Live,
    mut stopping: watch::Receiver<bool>,
) -> Result<(), ChatError> {
    tokio::pin!(protocol);
    tokio::select! {
        biased;
        _ = stopping.changed() => {
            live.edit(|state| {
                state.pending.clear();
                state.view.phase = ChatPhase::Closed;
            });
            Ok(())
        }
        () = live.ended.notified() => Err(ChatIssue::RuntimePanicked.into()),
        result = &mut protocol => result,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use catch_domain::shutdown::Shutdown;
    use catch_domain::shutdown::ShutdownError;
    #[cfg(unix)]
    use nix::errno::Errno;
    #[cfg(unix)]
    use std::cell::Cell;
    use std::time::Instant;

    #[tokio::test(flavor = "current_thread")]
    async fn protocol_failure_is_visible_before_cleanup_can_confirm_exit() {
        let (chats, live, _, _) = crate::tests::setup(None);
        live.edit(|state| state.view.phase = ChatPhase::Running);
        let _answer = live.request(catch_domain::ChatRequest {
            id: "permission".into(),
            kind: "permission".into(),
            title: "Run a tool".into(),
            choices: Vec::new(),
            schema: None,
        });
        let work = chats.shutdown.admit().unwrap();
        let (complete, completion) = tokio::sync::oneshot::channel();
        let diagnostics = Mutex::new(Diagnostics::default());
        let waiting =
            finish(Err(catch_domain::ChatIssue::ConnectionClosed.into()), &live, &diagnostics, async {
                completion.await.unwrap();
                work.confirm();
                Ok(())
            });
        tokio::pin!(waiting);
        assert!(tokio::time::timeout(Duration::from_millis(5), &mut waiting).await.is_err());
        let view = live.snapshot();
        assert!(view.requests.is_empty());
        assert_eq!(
            view.phase,
            ChatPhase::Failed,
            "protocol termination must be visible before cleanup (docs/adr/0006-native-chat.md)"
        );
        assert_eq!(
            view.error,
            Some(catch_domain::ChatFailure::ChatIssue { reason: catch_domain::ChatIssue::ConnectionClosed })
        );
        assert!(matches!(
            chats.prompt("runtime-1", "continue"),
            Err(ChatError::Issue(catch_domain::ChatIssue::NotReady))
        ));
        let shutdown = chats.request_shutdown();
        assert_eq!(shutdown.wait(Instant::now()), Err(ShutdownError::Unconfirmed));
        complete.send(()).unwrap();
        waiting.await.unwrap();
        shutdown.wait(Instant::now()).unwrap();
    }

    #[tokio::test(flavor = "current_thread")]
    async fn stderr_collected_while_cleanup_is_pending_enriches_the_failure() {
        let (chats, live, _, _) = crate::tests::setup(None);
        let work = chats.shutdown.admit().unwrap();
        let (complete, completion) = tokio::sync::oneshot::channel();
        let diagnostics = Mutex::new(Diagnostics::default());
        let waiting = finish(Err(ChatError::Message("protocol ended".into())), &live, &diagnostics, async {
            completion.await.unwrap();
            work.confirm();
            Ok(())
        });
        tokio::pin!(waiting);
        assert!(tokio::time::timeout(Duration::from_millis(5), &mut waiting).await.is_err());
        diagnostics.lock().unwrap().push(&live, b"late shutdown diagnostic");
        assert_eq!(
            live.snapshot().error,
            Some(catch_domain::ChatFailure::Diagnostic {
                message: "protocol ended\nlate shutdown diagnostic".into(),
            }),
            "stderr collected during cleanup stays visible (docs/adr/0006-native-chat.md)"
        );
        let shutdown = chats.request_shutdown();
        assert_eq!(shutdown.wait(Instant::now()), Err(ShutdownError::Unconfirmed));
        complete.send(()).unwrap();
        waiting.await.unwrap();
        shutdown.wait(Instant::now()).unwrap();
    }

    #[cfg(unix)]
    #[tokio::test(flavor = "current_thread")]
    async fn permission_denied_keeps_the_same_worker_pending_until_the_group_is_absent() {
        let shutdown = Arc::new(Shutdown::default());
        let work = shutdown.admit().unwrap();
        let absent = Cell::new(false);
        let waiting = async {
            wait_for_group_exit(|| if absent.get() { Err(Errno::ESRCH) } else { Err(Errno::EPERM) }, |_| {})
                .await
                .unwrap();
            work.confirm();
        };
        tokio::pin!(waiting);
        shutdown.close();
        assert!(
            tokio::time::timeout(Duration::from_millis(5), &mut waiting).await.is_err(),
            "EPERM is not exit evidence (docs/adr/0006-native-chat.md)"
        );
        assert_eq!(shutdown.wait(Instant::now()), Err(ShutdownError::Unconfirmed));
        absent.set(true);
        waiting.await;
        shutdown.wait(Instant::now()).expect("the same worker confirmed actual group absence");
    }

    #[cfg(unix)]
    #[tokio::test(flavor = "current_thread")]
    async fn an_existing_group_is_waited_on_and_other_probe_errors_are_preserved() {
        let mut observations = [Ok(()), Err(Errno::ESRCH)].into_iter();
        wait_for_group_exit(|| observations.next().expect("stop once absence is confirmed"), |_| {})
            .await
            .unwrap();
        assert!(observations.next().is_none());
        let error = wait_for_group_exit(|| Err(Errno::EIO), |_| {}).await.unwrap_err();
        assert!(error.to_string().contains("Could not confirm the agent group stopped: EIO"));
    }

    #[cfg(unix)]
    #[tokio::test(flavor = "current_thread", start_paused = true)]
    async fn persistent_denial_is_reported_once_while_exit_stays_unconfirmed() {
        let (chats, live, _, _) = crate::tests::setup(None);
        live.edit(|state| state.view.phase = ChatPhase::Closed);
        let work = chats.shutdown.admit().unwrap();
        let absent = Cell::new(false);
        let reports = Cell::new(0);
        let waiting = async {
            wait_for_group_exit(
                || if absent.get() { Err(Errno::ESRCH) } else { Err(Errno::EPERM) },
                |error| {
                    reports.set(reports.get() + 1);
                    let _ = live.end_with_process_error(group_error(error));
                },
            )
            .await
            .unwrap();
            work.confirm();
        };
        tokio::pin!(waiting);
        assert!(tokio::time::timeout(Duration::from_millis(100), &mut waiting).await.is_err());
        assert_eq!(live.snapshot().phase, ChatPhase::Closed, "brief denial is not a conversation failure");
        assert_eq!(reports.get(), 0);
        assert!(tokio::time::timeout(EXIT_GRACE * 2, &mut waiting).await.is_err());
        let view = live.snapshot();
        assert_eq!(view.phase, ChatPhase::Failed);
        assert!(format!("{:?}", view.error).contains("EPERM"));
        let shutdown = chats.request_shutdown();
        assert_eq!(shutdown.wait(Instant::now()), Err(ShutdownError::Unconfirmed));
        assert!(tokio::time::timeout(EXIT_GRACE * 2, &mut waiting).await.is_err());
        assert_eq!(reports.get(), 1, "persistent denial is not reported on every cleanup poll");
        absent.set(true);
        waiting.await;
        shutdown.wait(Instant::now()).expect("only observed absence confirms cleanup");
    }
}
