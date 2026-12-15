//! Only a lost or timed-out initialization transport permits a single environment fallback.

use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Mutex, PoisonError};

use agent_client_protocol::{Agent, ConnectionTermination, ConnectionTo, ErrorCode};
use catch_domain::{ChatIssue, ChatStartupReason, ChatStartupStage, SystemText};

use crate::ChatError;

const PENDING: u8 = 0;
const INITIALIZED: u8 = 1;
const RETRYABLE: u8 = 2;

#[derive(Default)]
pub(super) struct Startup {
    stage: AtomicU8,
    connection: Mutex<Option<ConnectionTo<Agent>>>,
    opened: AtomicBool,
    timeout: AtomicBool,
}

impl Startup {
    pub(super) fn initialized(&self) {
        self.stage.store(INITIALIZED, Ordering::Release);
    }

    pub(super) fn opened(&self) {
        self.opened.store(true, Ordering::Release);
    }

    pub(super) fn connected(&self, connection: ConnectionTo<Agent>) {
        *self.connection.lock().unwrap_or_else(PoisonError::into_inner) = Some(connection);
    }

    fn transport_error(&self, error: &agent_client_protocol::Error) -> bool {
        let termination = self
            .connection
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_ref()
            .and_then(ConnectionTo::termination);
        // A fast exit can break the initialization write before EOF wins the driver race.
        // Driver provenance distinguishes this IO failure from a peer's internal-error response.
        let lost = agent_client_protocol::is_incoming_transport_closed(error)
            || matches!(termination, Some(ConnectionTermination::TransportError(ref cause)) if cause.code == ErrorCode::INTERNAL_ERROR);
        if lost {
            self.mark_retryable();
        }
        lost
    }

    pub(super) fn timed_out(&self) {
        self.timeout.store(true, Ordering::Release);
        self.mark_retryable();
    }

    fn mark_retryable(&self) {
        let _ = self.stage.compare_exchange(PENDING, RETRYABLE, Ordering::AcqRel, Ordering::Acquire);
    }

    pub(super) fn can_retry(&self) -> bool {
        self.stage.load(Ordering::Acquire) == RETRYABLE
    }

    pub(super) fn is_initialized(&self) -> bool {
        self.stage.load(Ordering::Acquire) == INITIALIZED
    }

    pub(super) fn error(&self, error: &agent_client_protocol::Error) -> ChatError {
        let transport_lost = self.transport_error(error);
        if self.opened.load(Ordering::Acquire) {
            return ChatIssue::ConnectionFailed { detail: redacted(&error.to_string()) }.into();
        }
        let reason = if error.code == ErrorCode::AUTH_REQUIRED {
            ChatStartupReason::Authentication
        } else if self.timeout.load(Ordering::Acquire) {
            ChatStartupReason::TimedOut
        } else if transport_lost {
            ChatStartupReason::TransportClosed
        } else if matches!(
            error.code,
            ErrorCode::PARSE_ERROR
                | ErrorCode::INVALID_REQUEST
                | ErrorCode::METHOD_NOT_FOUND
                | ErrorCode::INVALID_PARAMS
        ) || error.code == agent_client_protocol::v2::schema::ErrorCode::UnsupportedProtocolVersion
        {
            ChatStartupReason::Protocol
        } else {
            ChatStartupReason::Other
        };
        failure(
            if self.is_initialized() { ChatStartupStage::Session } else { ChatStartupStage::Initialize },
            reason,
            &error.to_string(),
        )
    }
}

pub(super) fn failure(stage: ChatStartupStage, reason: ChatStartupReason, detail: &str) -> ChatError {
    ChatIssue::StartupFailed { stage, reason, exit_status: None, detail: redacted(detail) }.into()
}

fn redacted(detail: &str) -> SystemText {
    SystemText::verbatim(catch_redact::redact(detail).text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_timeout_is_typed_without_becoming_an_initialization_retry() {
        let startup = Startup::default();
        startup.initialized();
        startup.timed_out();
        assert!(!startup.can_retry());
        assert!(matches!(
            startup.error(&agent_client_protocol::Error::internal_error()),
            ChatError::Issue(ChatIssue::StartupFailed {
                stage: ChatStartupStage::Session,
                reason: ChatStartupReason::TimedOut,
                ..
            })
        ));
        startup.opened();
        assert!(
            matches!(
                startup.error(&agent_client_protocol::Error::internal_error()),
                ChatError::Issue(ChatIssue::ConnectionFailed { .. })
            ),
            "a later turn failure is not attributed to startup"
        );
    }
}
