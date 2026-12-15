//! Keep a bounded stderr tail attached to the failure that this connection reported.

use std::collections::VecDeque;

use catch_domain::{ChatFailure, ChatIssue, ChatPhase, SystemText};

use crate::{ChatError, state::Live};

const TAIL_LIMIT: usize = 8192;

struct Failure {
    base: String,
    published: ChatFailure,
}

#[derive(Default)]
pub(super) struct Diagnostics {
    tail: VecDeque<u8>,
    failure: Option<Failure>,
    previous: Option<String>,
    exit_status: Option<SystemText>,
}

pub(super) fn joined(previous: &str, current: &str) -> String {
    format!("Original startup attempt:\n{previous}\nIsolated startup attempt:\n{current}")
}

impl Diagnostics {
    pub(super) fn remember(&mut self, previous: &str) {
        self.previous = Some(previous.to_owned());
    }

    pub(super) fn deferred(&mut self, error: &ChatError) -> String {
        let tail = String::from_utf8_lossy(self.tail.make_contiguous());
        let error = match &self.exit_status {
            Some(status) => format!("{error}\nProcess exit status (after cleanup): {status}"),
            None => error.to_string(),
        };
        let error = catch_redact::redact(&error).text;
        let tail = catch_redact::redact(&tail).text;
        // Reserve room for the newest stderr even if the transport's error is unusually long.
        let mut error_end = error.len().min(TAIL_LIMIT / 2);
        while !error.is_char_boundary(error_end) {
            error_end -= 1;
        }
        let budget = TAIL_LIMIT - error_end - 1;
        let mut tail_start = tail.len().saturating_sub(budget);
        while !tail.is_char_boundary(tail_start) {
            tail_start += 1;
        }
        format!("{}\n{}", &error[..error_end], &tail[tail_start..])
    }

    pub(super) fn push(&mut self, live: &Live, bytes: &[u8]) {
        self.tail.extend(bytes);
        let overflow = self.tail.len().saturating_sub(TAIL_LIMIT);
        self.tail.drain(..overflow);
        self.refresh(live);
    }

    pub(super) fn exited(&mut self, live: &Live, status: std::process::ExitStatus) {
        self.exit_status = Some(SystemText::verbatim(status.to_string()));
        self.refresh(live);
    }

    pub(super) fn fail(&mut self, live: &Live, error: ChatError) {
        let installed = live.end_with_error(ChatPhase::Failed, error);
        self.report(live, installed);
    }

    pub(super) fn process_failed(&mut self, live: &Live, error: ChatError) {
        let installed = live.end_with_process_error(error);
        self.report(live, installed);
    }

    fn report(&mut self, live: &Live, installed: Option<ChatFailure>) {
        if self.failure.is_none() {
            self.failure = installed.map(|published| {
                let base = match &published {
                    ChatFailure::ChatIssue { reason: ChatIssue::StartupFailed { detail, .. } } => {
                        detail.to_string()
                    }
                    _ => published.to_string(),
                };
                let base =
                    self.previous.as_ref().map_or_else(|| base.clone(), |previous| joined(previous, &base));
                Failure { base, published }
            });
        }
        self.refresh(live);
    }

    fn refresh(&mut self, live: &Live) {
        let Some(failure) = &mut self.failure else { return };
        // Exit metadata enriches startup failures only. Otherwise it would turn an unchanged
        // typed conversation failure into plain diagnostic text and lose its recovery advice.
        let startup_exit = self.exit_status.is_some()
            && matches!(
                &failure.published,
                ChatFailure::ChatIssue { reason: ChatIssue::StartupFailed { .. } }
            );
        if self.tail.is_empty() && self.previous.is_none() && !startup_exit {
            return;
        }
        let detail = String::from_utf8_lossy(self.tail.make_contiguous());
        let message =
            if detail.is_empty() { failure.base.clone() } else { format!("{}\n{detail}", failure.base) };
        let next = match &failure.published {
            ChatFailure::ChatIssue { reason: ChatIssue::StartupFailed { stage, reason, .. } } => {
                ChatFailure::ChatIssue {
                    reason: ChatIssue::StartupFailed {
                        stage: *stage,
                        reason: *reason,
                        exit_status: self.exit_status.clone(),
                        detail: SystemText::verbatim(catch_redact::redact(&message).text),
                    },
                }
            }
            _ => ChatError::Message(message).into(),
        };
        if next == failure.published {
            return;
        }
        // Turn cancellation also sets stopping. The phase and this reporter's last published
        // value establish whether the failed connection still owns these diagnostics.
        if live.edit(|state| {
            if state.view.phase != ChatPhase::Failed || state.view.error.as_ref() != Some(&failure.published)
            {
                return false;
            }
            state.view.error = Some(next.clone());
            true
        }) {
            failure.published = next;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_exit_status_alone_does_not_erase_an_established_connections_typed_failure() {
        #[cfg(unix)]
        use std::os::unix::process::ExitStatusExt as _;
        #[cfg(windows)]
        use std::os::windows::process::ExitStatusExt as _;
        for issue in [
            ChatIssue::ConnectionClosed,
            ChatIssue::ConnectionFailed { detail: SystemText::verbatim("connection lost") },
        ] {
            let (_, live, _, _) = crate::tests::setup(None);
            let mut diagnostics = Diagnostics::default();
            diagnostics.fail(&live, issue.into());
            let original = live.summary().error;
            diagnostics.exited(&live, std::process::ExitStatus::from_raw(0));
            assert_eq!(
                live.summary().error,
                original,
                "exit metadata must preserve localized recovery (docs/testing.md)"
            );
        }
    }

    #[test]
    fn startup_stderr_enrichment_preserves_classification_and_redacts_late_output() {
        let (_, live, _, _) = crate::tests::setup(None);
        let mut diagnostics = Diagnostics::default();
        diagnostics.remember("original startup attempt");
        diagnostics.fail(
            &live,
            crate::startup::failure(
                catch_domain::ChatStartupStage::Initialize,
                catch_domain::ChatStartupReason::TransportClosed,
                "incoming transport closed",
            ),
        );
        diagnostics.push(&live, b"API_TOKEN=startupDiagnosticSecret123");
        let failure = serde_json::to_value(live.summary().error).unwrap();
        assert_eq!(failure["reason"]["stage"], "initialize");
        assert_eq!(failure["reason"]["reason"], "transport_closed");
        assert!(failure["reason"]["exit_status"].is_null());
        let detail = failure["reason"]["detail"].as_str().unwrap();
        assert!(detail.contains("original startup attempt"));
        assert!(detail.contains("incoming transport closed"));
        assert!(!detail.contains("startupDiagnosticSecret123"));
    }

    #[test]
    fn a_failure_while_cancelling_preserves_captured_and_late_stderr() {
        let (chats, live, _controls, _) = crate::tests::setup(None);
        live.edit(|state| state.view.phase = ChatPhase::Ready);
        chats.prompt("runtime-1", "work").unwrap();
        chats.cancel("runtime-1").unwrap();
        assert_eq!(live.summary().phase, ChatPhase::Cancelling);
        let mut diagnostics = Diagnostics::default();
        diagnostics.push(&live, b"captured before failure");
        diagnostics.fail(&live, ChatError::Message("connection ended during cancellation".into()));
        diagnostics.push(&live, b" and late stderr");
        assert_eq!(
            live.summary().error,
            Some(ChatFailure::Diagnostic {
                message: "connection ended during cancellation\ncaptured before failure and late stderr"
                    .into(),
            }),
            "cancelling a turn does not close its diagnostics (docs/adr/0006-native-chat.md)"
        );
    }

    #[test]
    fn a_reporter_does_not_claim_a_preexisting_typed_failure() {
        let (_, live, _, _) = crate::tests::setup(None);
        live.fail(catch_domain::ChatIssue::MemoryLimit.into());
        let original = live.summary().error;
        let mut diagnostics = Diagnostics::default();
        diagnostics.remember("an earlier startup attempt");
        diagnostics.fail(&live, catch_domain::ChatIssue::ConnectionClosed.into());
        diagnostics.push(&live, b"late shutdown diagnostic");
        assert_eq!(
            live.summary().error,
            original,
            "stderr must not rewrite an earlier typed failure (docs/adr/0006-native-chat.md)"
        );
    }

    #[test]
    fn deferred_startup_diagnostics_are_bounded_redacted_and_preserved_without_new_stderr() {
        let (_, live, _, _) = crate::tests::setup(None);
        let mut first = Diagnostics::default();
        first.push(&live, b"API_TOKEN=priorStartupSecret123");
        let redacted = first.deferred(&ChatError::Message("original startup failure".into()));
        assert!(!redacted.contains("priorStartupSecret123"));
        first.push(&live, "界".repeat(TAIL_LIMIT / 3).as_bytes());
        let previous = first.deferred(&ChatError::Message("original startup failure".into()));
        assert!(previous.len() <= TAIL_LIMIT);
        assert!(previous.starts_with("original startup failure"));
        assert!(!previous.contains("priorStartupSecret123"));
        let mut second = Diagnostics::default();
        second.remember(&previous);
        second.fail(&live, ChatError::Message("isolated startup failure".into()));
        let message = live.summary().error.unwrap().to_string();
        assert!(message.contains("original startup failure"));
        assert!(message.contains("isolated startup failure"));
        second.push(&live, b"late detail");
        let message = live.summary().error.unwrap().to_string();
        assert_eq!(message.matches("Original startup attempt:").count(), 1);
        assert!(message.ends_with("late detail"));
    }

    #[test]
    fn deferred_summary_keeps_the_newest_stderr_after_its_error_prefix() {
        let (_, live, _, _) = crate::tests::setup(None);
        for padding in ["x".repeat(TAIL_LIMIT), "界".repeat(TAIL_LIMIT / 3)] {
            let mut diagnostics = Diagnostics::default();
            diagnostics.push(&live, padding.as_bytes());
            diagnostics.push(&live, b"\ncritical final startup error");
            let previous = diagnostics.deferred(&ChatError::Message("original startup failure".into()));
            assert!(previous.len() <= TAIL_LIMIT);
            assert!(previous.starts_with("original startup failure"));
            assert!(previous.ends_with("critical final startup error"));
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn later_stderr_does_not_amend_a_connection_closed_directly_or_by_shutdown() {
        for shutdown in [false, true] {
            let (chats, live, _controls, _) = crate::tests::setup(None);
            let mut diagnostics = Diagnostics::default();
            diagnostics.fail(&live, ChatError::Message("root".into()));
            let original = live.summary().error;
            if shutdown {
                let stopping = chats.stopping.subscribe();
                chats.request_shutdown();
                crate::process::until_stopped(std::future::pending(), &live, stopping).await.unwrap();
            } else {
                chats.close("runtime-1").unwrap();
            }
            diagnostics.push(&live, b"late shutdown diagnostic");
            let view = live.summary();
            assert_eq!(view.phase, ChatPhase::Closed);
            assert_eq!(
                view.error, original,
                "cleanup diagnostics cannot amend a closed connection (docs/adr/0006-native-chat.md)"
            );
        }
    }

    #[test]
    fn stderr_added_to_an_owned_failure_is_redacted() {
        let (_, live, _, _) = crate::tests::setup(None);
        let mut diagnostics = Diagnostics::default();
        diagnostics.fail(&live, ChatError::Message("root".into()));
        let secret = "diagnosticSecretToken123";
        diagnostics.push(&live, format!("API_TOKEN={secret}").as_bytes());
        let message = live.summary().error.unwrap().to_string();
        assert!(message.starts_with("root\n"));
        assert!(!message.contains(secret), "late stderr uses the normal error redaction boundary");
    }

    #[test]
    fn early_and_late_stderr_enrich_the_original_failure_without_repetition() {
        let (_, live, _, _) = crate::tests::setup(None);
        let mut diagnostics = Diagnostics::default();
        diagnostics.push(&live, b"early");
        diagnostics.fail(&live, ChatError::Message("root".into()));
        diagnostics.push(&live, b" and late");
        diagnostics.fail(&live, ChatError::Message("later cleanup error".into()));
        assert_eq!(
            live.summary().error,
            Some(ChatFailure::Diagnostic { message: "root\nearly and late".into() })
        );
    }

    #[test]
    fn later_stderr_does_not_replace_a_different_failure_or_occupied_reason() {
        let (_, live, _, _) = crate::tests::setup(None);
        let mut diagnostics = Diagnostics::default();
        diagnostics.fail(&live, ChatError::Message("root".into()));
        let other = ChatFailure::Diagnostic { message: "another failure".into() };
        live.edit(|state| state.view.error = Some(other.clone()));
        diagnostics.push(&live, b"late stderr");
        assert_eq!(live.summary().error, Some(other.clone()));
        live.edit(|state| state.view.phase = ChatPhase::Occupied);
        let mut occupied = Diagnostics::default();
        occupied.fail(&live, ChatError::Message("cleanup error".into()));
        occupied.push(&live, b"more stderr");
        let view = live.summary();
        assert_eq!(view.phase, ChatPhase::Occupied);
        assert_eq!(view.error, Some(other));
    }

    #[test]
    fn stderr_enrichment_keeps_only_the_bounded_tail() {
        let (_, live, _, _) = crate::tests::setup(None);
        let mut diagnostics = Diagnostics::default();
        diagnostics.fail(&live, ChatError::Message("root".into()));
        diagnostics.push(&live, b"discarded prefix");
        diagnostics.push(&live, &vec![b'x'; TAIL_LIMIT]);
        assert_eq!(diagnostics.tail.len(), TAIL_LIMIT);
        assert_eq!(live.summary().error.unwrap().to_string(), format!("root\n{}", "x".repeat(TAIL_LIMIT)));
    }
}
