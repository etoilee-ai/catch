//! Chat decisions that can be worded independently of system diagnostics.

use serde::{Deserialize, Serialize};

use crate::SystemText;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum ChatStartupStage {
    Spawn,
    Initialize,
    Session,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum ChatStartupReason {
    SpawnFailed,
    TransportClosed,
    TimedOut,
    Authentication,
    Protocol,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "code", rename_all = "snake_case")]
pub enum ChatIssue {
    #[error(
        "Source history is no longer on this machine. Archived facts are read-only; copy context to start a new conversation."
    )]
    ArchivedOnly,
    #[error("Select one of the permission options offered by this request.")]
    InvalidPermission,
    #[error("Unknown form response.")]
    UnknownFormAnswer,
    #[error("The answer does not match the requested form.")]
    InvalidFormAnswer,
    #[error("Close a conversation before opening another (8 maximum).")]
    TooManyConnections,
    #[error("This conversation is not ready for a message.")]
    NotReady,
    #[error("Agent process has stopped; delivery is unknown. Reopen its history before retrying.")]
    DeliveryUnknown,
    #[error("Agent process has stopped.")]
    AgentStopped,
    #[error("This request is no longer pending.")]
    RequestFinished,
    #[error("Agent is no longer waiting for this answer.")]
    AnswerNoLongerExpected,
    #[error("Original content is unavailable in this runtime.")]
    RuntimeContentUnavailable,
    #[error("Conversation runtime has closed.")]
    RuntimeClosed,
    #[error("A message must contain text and be smaller than 1 MiB.")]
    InvalidMessage,
    #[error("Context must contain text, and with the instruction be smaller than 1 MiB.")]
    InvalidHandoffContext,
    #[error("Choose an absolute working directory.")]
    WorkingDirectoryNotAbsolute,
    #[error("Source conversation identifier cannot be included in a relay marker.")]
    RelayIdentityNotEncodable,
    #[error("Close an unused handoff preview first.")]
    TooManyHandoffs,
    #[error("This preview was already used or closed. Prepare a new preview.")]
    HandoffUsed,
    #[error("Conversation identity changed.")]
    IdentityChanged,
    #[error("This file was not observed in the conversation.")]
    FileNotObserved,
    #[error("The conversation has no recorded working directory for file actions.")]
    RecordedDirectoryMissing,
    #[error("Git history timed out.")]
    GitTimeout,
    #[error("Git history is unavailable.")]
    GitUnavailable,
    #[error("There is no room for another message in this connection.")]
    NoSpaceForMessage,
    #[error("Chat reached its 64 MiB memory limit. Stop and reopen from the agent's session file.")]
    MemoryLimit,
    #[error("This turn is no longer accepting follow-up messages.")]
    FollowupClosed,
    #[error("Agent connection closed. Check its history before retrying; delivery may have occurred.")]
    ConnectionClosed,
    #[error("Could not connect to the agent: {detail}. Check the CLI login and adapter version.")]
    ConnectionFailed { detail: SystemText },
    #[error("Agent startup failed at {stage:?} ({reason:?}): {detail}")]
    StartupFailed {
        stage: ChatStartupStage,
        reason: ChatStartupReason,
        /// Status observed during cleanup; it may reflect Catch terminating the process.
        exit_status: Option<SystemText>,
        detail: SystemText,
    },
    #[error(
        "Agent ended the request: {detail}. Check its history before retrying; delivery may have occurred."
    )]
    RequestFailed { detail: SystemText },
    #[error("Agent stopped the turn at its token limit.")]
    MaxTokens,
    #[error("Agent stopped the turn at its limit of requests per turn.")]
    MaxTurnRequests,
    #[error("Agent refused to continue; this prompt and what followed it are left out of the next turn.")]
    Refusal,
    #[error(
        "Agent did not acknowledge cancellation. Its process was stopped; reopen history before sending again."
    )]
    CancellationTimedOut,
    #[error("The adapter did not negotiate ACP v1. Update the bundled adapter.")]
    ProtocolMismatch,
    #[error("This agent connection cannot reopen an existing conversation.")]
    ReopenUnsupported,
    /// Catch's own chat code panicked, not the agent; the connection ends and Catch stops the agent.
    #[error(
        "Catch hit an internal error and ended this connection. Check its history before retrying; delivery may have occurred."
    )]
    RuntimePanicked,
    #[error("Native chat is not supported for {agent}.")]
    UnsupportedAgent { agent: String },
}
