//! 要处理的对话 (ADR-0007): conversations Catch ran itself that need the user, from what Catch saw of
//! them. A conversation run anywhere else never appears here.

use serde::{Deserialize, Serialize};

use crate::{ChatFailure, ChatIssue, Millis, SessionSummary};

/// How a turn Catch ran ended, as Catch saw it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChatRunEnd {
    /// The agent finished the turn.
    Completed,
    /// The agent ended the turn with an error or an abnormal stop; `None` when Catch has no code
    /// for why, as for turns recorded before it kept one.
    Failed { reason: Option<ChatIssue> },
    /// The user stopped the turn or closed its conversation.
    Stopped,
    /// The connection to the agent broke during the turn.
    Lost { reason: ChatFailure },
    /// Catch quit while the turn was running; found on the next launch.
    Quit,
}

/// A turn Catch runs started or ended (ADR-0007). The shell records these with the writer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChatRunEvent {
    Started { agent: String, session_id: String, at: Millis },
    Ended { agent: String, session_id: String, at: Millis, end: ChatRunEnd },
}

/// The latest turn Catch ran in one conversation and what the user did about it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatRun {
    pub agent: String,
    pub session_id: String,
    pub started_at: Millis,
    /// `None` while the turn runs, or until Catch learns how it ended.
    pub ended_at: Option<Millis>,
    pub end: Option<ChatRunEnd>,
    /// The user last had the conversation open in Catch.
    pub viewed_at: Option<Millis>,
    /// The user ignored it in 要处理.
    pub ignored_at: Option<Millis>,
}

/// Why a conversation is in 要处理.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AttentionState {
    /// The agent waits for the user: `request` is `permission` or `form` (a question), `title`
    /// what the agent asks, in its words.
    Waiting { request: String, title: String },
    /// The turn ended in an error or an abnormal stop the user has not seen; `reason` is `None`
    /// when Catch has no code for why.
    Failed { reason: Option<ChatIssue> },
    /// The connection broke during the turn (`reason` says how), or Catch quit while it ran.
    Interrupted { reason: Option<ChatFailure> },
    /// The turn finished after the user last had the conversation open.
    Finished,
    /// The agent is working on the turn.
    Running,
}

/// One conversation in 要处理.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct AttentionItem {
    pub agent: String,
    pub session_id: String,
    pub state: AttentionState,
    /// When the state began: the turn's start, or its end once it ended.
    #[cfg_attr(feature = "specta", specta(type = f64))]
    pub at: Millis,
    /// The open connection, for the states seen live.
    pub runtime_id: Option<String>,
    /// `None` until Catch has indexed the conversation's records.
    pub session: Option<SessionSummary>,
}
