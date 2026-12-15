//! Ephemeral native chat views. These types are never written to Catch's archive or index.

use serde::{Deserialize, Serialize};

use crate::SystemText;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum ChatPhase {
    Connecting,
    Ready,
    Running,
    Cancelling,
    Occupied,
    Failed,
    Closed,
}

/// A failed chat operation carries a Catch decision or a diagnostic from the failing system.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ChatFailure {
    #[error("{reason}")]
    ChatIssue { reason: crate::ChatIssue },
    #[error("{message}")]
    Diagnostic { message: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ChatSteerOutcome {
    Injected,
    Rejected {
        failure: ChatFailure,
    },
    Unconfirmed {
        message: String,
    },
    /// Catch is stopping and took no follow-up.
    Shutdown {
        reason: crate::shutdown::ShutdownError,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum ChatKind {
    User,
    /// Context carried into the conversation for the agent, shown apart from the user's words.
    Context,
    /// A task another app started on its own, shown apart from the user's words.
    Task,
    Assistant,
    Thought,
    Tool,
    Plan,
    Image,
    Notice,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum ChatImageSender {
    User,
    Assistant,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum ChatReplyStage {
    Interim,
    Final,
}

/// The source identifies who sent the image and its owning message or producing tool entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ChatImage {
    pub sender: ChatImageSender,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_id: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum ChatToolKind {
    Read,
    Edit,
    Delete,
    Move,
    Search,
    Execute,
    Think,
    Fetch,
    SwitchMode,
    #[default]
    Other,
}

/// Facts for a compact tool label. The provider's full title remains on `ChatEntry`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ChatTool {
    pub kind: ChatToolKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
}

/// An explicit reader contract; content must not be guessed from terminal output text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum ChatDetailFormat {
    Text,
    SourceTextBlocks,
}

/// Terminal facts belong to the same detail version as its raw diagnostic body.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ChatTerminal {
    /// Exact output prefix in JavaScript UTF-16 code units, absent when output is unavailable.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_utf16: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "specta", specta(type = Option<f64>))]
    pub exit_code: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signal: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ChatEntryNotice {
    RecordTooLarge { bytes: u32 },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ChatEntry {
    pub id: String,
    /// Other physical prompt or tool entry IDs merged into this row, for source navigation only.
    #[serde(default, skip_serializing_if = "crate::ChatSourceAliases::is_empty")]
    #[cfg_attr(feature = "specta", specta(type = std::collections::BTreeSet<String>))]
    pub source_aliases: crate::ChatSourceAliases,
    /// Native message identity when the source or protocol provides it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    pub kind: ChatKind,
    pub title: String,
    /// Text messages, or the tail of a tool's output. Full tool content is requested on expansion.
    pub text: String,
    pub status: String,
    pub detail_bytes: u32,
    /// True when the readable preview was shortened by a line or Unicode-scalar limit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_truncated: Option<bool>,
    /// Temporary detail revision: runtime version or source image fingerprint. Source locators
    /// independently verify the exact original record before exposing its body.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail_revision: Option<String>,
    /// `None` selects the core's structured ACP detail projection.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail_format: Option<ChatDetailFormat>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal: Option<ChatTerminal>,
    /// The detail contains a structured file diff that can be opened for review.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_file_diff: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<ChatImage>,
    /// Only set when a source or the live protocol confirms the reply's stage.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_stage: Option<ChatReplyStage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool: Option<ChatTool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notice: Option<ChatEntryNotice>,
    pub unavailable_bytes: u32,
    pub paths: Vec<String>,
    /// When the source record says it was written; `None` for entries of a live connection, whose
    /// agent does not say, and for records without a time.
    #[cfg_attr(feature = "specta", specta(type = Option<f64>))]
    pub at: Option<crate::Millis>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ChatChoice {
    pub id: String,
    pub name: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ChatRequest {
    /// Local request identity; never reused across turns or processes.
    pub id: String,
    pub kind: String,
    pub title: String,
    pub choices: Vec<ChatChoice>,
    /// ACP's standard form JSON Schema, only for elicitation requests.
    pub schema: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ChatSnapshot {
    pub runtime_id: String,
    pub agent: String,
    pub session_id: Option<String>,
    pub cwd: String,
    pub phase: ChatPhase,
    pub turn: u32,
    pub can_steer: bool,
    /// The unconfirmed live provider-text tail; metadata-only runtime lists always return null.
    #[serde(default)]
    pub streaming_entry_id: Option<String>,
    pub entries: Vec<ChatEntry>,
    /// A warning from the recorded history captured before the agent was connected.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub history_notice: Option<crate::HistoryNotice>,
    pub requests: Vec<ChatRequest>,
    pub error: Option<ChatFailure>,
    #[serde(default)]
    pub auth_required: bool,
    pub stop_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ChatEntryChange {
    Replace {
        index: u32,
        entry: Box<ChatEntry>,
    },
    Append {
        index: u32,
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reply_stage: Option<ChatReplyStage>,
    },
}

/// Selected-runtime updates. Snapshot entries are populated only for an initial or expired cursor.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ChatDelta {
    pub cursor: u32,
    pub reset: bool,
    pub snapshot: ChatSnapshot,
    pub changes: Vec<ChatEntryChange>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ChatHistory {
    pub agent: String,
    pub session_id: String,
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git_branch: Option<String>,
    /// Explicitly linked child sessions; their transcript is loaded only when opened.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub branches: Vec<ChatHistoryBranch>,
    /// The agent keeps this parent with its archived conversations.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived: Option<bool>,
    pub source_available: bool,
    pub entries: Vec<ChatEntry>,
    pub notice: Option<crate::HistoryNotice>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ChatHistoryBranch {
    pub id: String,
    /// Prefix of this linked file's recorded entry IDs, used to locate search results.
    pub record_prefix: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ChatCapability {
    pub agent: String,
    pub available: bool,
    /// Why it is unavailable, in the words of what failed; `None` when a code says why.
    pub reason: Option<SystemText>,
    pub setup_issue: Option<ChatSetupIssue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub setup_failure: Option<crate::ChatSetupFailure>,
    /// Catch is stopping, so no conversation starts.
    pub shutdown: Option<crate::shutdown::ShutdownError>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum ChatSetupIssue {
    MissingCli,
    OldCli,
}

/// Adapter output for a source record. Rich content is never sent to the archive writer.
#[derive(Debug, Clone)]
pub struct HistoryItem<D = String> {
    pub entry: ChatEntry,
    /// Adapter-owned merge identity within one session/branch; the entry ID retains source location.
    pub logical_id: Option<String>,
    pub detail: Option<D>,
}

impl<D> HistoryItem<D> {
    /// Preserve list metadata while changing how the caller retains optional rich content.
    pub fn map_detail<T>(self, map: impl FnOnce(D) -> T) -> HistoryItem<T> {
        HistoryItem { entry: self.entry, logical_id: self.logical_id, detail: self.detail.map(map) }
    }
}

/// Immutable final preview. A confirmation consumes its identity at most once.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ChatHandoff {
    pub id: String,
    pub target: String,
    pub cwd: String,
    pub markdown: String,
    pub masked: u32,
}

/// What the user reviewed for a handoff: the generated context as they edited it, and their own
/// instruction for the new agent, which alone counts as what they said.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ChatHandoffText {
    pub context: String,
    pub instruction: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ChatRelay {
    pub agent: String,
    pub session_id: String,
    pub source_agent: String,
    pub source_session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_project_id: Option<String>,
}
