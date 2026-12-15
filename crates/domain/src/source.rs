use serde::{Deserialize, Serialize};

use crate::Millis;

/// Identifies an agent, such as `claude-code` or `codex`. A string, not an enum, so adding an
/// adapter changes nothing outside its own crate and the registry.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(transparent)]
pub struct AgentId(pub String);

impl AgentId {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// What an adapter tells the rest of the app about its agent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct AgentInfo {
    pub id: AgentId,
    /// Shown to the user, e.g. "Claude Code".
    pub name: String,
    /// Whether Catch can reopen one of the agent's conversations in it; when it cannot, the UI
    /// offers only the other ways to continue (FR-24).
    pub can_resume: bool,
    /// The folders in the agent's configuration directory that hold its sessions, named when the
    /// user chooses that directory.
    pub session_folders: Vec<String>,
    /// The agent's official page on installing it.
    pub install_url: String,
    /// The agent's official page on signing in.
    pub sign_in_url: String,
}

/// A session file is either the conversation itself or a side branch of it (a sub-agent run),
/// which belongs to the same session but holds no words of the user.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FileRole {
    Main,
    Sidechain,
}

/// Hashes of a file's first bytes and of the bytes just before the read offset. When they no
/// longer match, the agent rewrote the file and it is read again as a new version.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Fingerprint {
    pub head_len: u32,
    pub head: u64,
    pub tail_len: u32,
    pub tail: u64,
}

/// How far a file has been read.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Cursor {
    pub offset: u64,
    pub fingerprint: Fingerprint,
    /// On-disk size and modification time when last read.
    pub size: u64,
    pub modified: Millis,
    /// A change in encoding requires checking the fingerprint over the decoded bytes.
    #[serde(default)]
    pub compressed: bool,
}

/// Whether an agent's write created a file or changed an existing one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WriteAction {
    Created,
    Modified,
}

/// The latest usable name observed in an agent's separate conversation title index.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourceSessionTitle {
    pub session_id: String,
    pub text: String,
}

/// What a parser found in one archived record.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Event {
    /// Source of a native handoff, recovered from the first prompt marker.
    Relay {
        agent: String,
        session_id: String,
    },
    /// A name recorded by the source for the conversation.
    SessionTitle {
        text: String,
        /// A name chosen by the user takes precedence over an automatic name.
        manual: bool,
    },
    /// A canonical request, verbatim. Its record's provenance determines personal-prompt admission.
    Prompt {
        text: String,
    },
    /// Text in a user-role message that the user did not write as an instruction. The conversation
    /// shows it; it is never a prompt, a title or a count of what the user said.
    Context {
        text: String,
        origin: ContextOrigin,
    },
    /// The user sent an image message without words.
    ImagePrompt,
    /// Text the agent wrote to the user.
    Reply {
        text: String,
    },
    ToolCall {
        name: String,
        /// The path, command or pattern the call is about, when it has one.
        target: Option<String>,
        /// The file the call writes, for tools that write files.
        writes: Option<String>,
    },
    FileWritten {
        path: String,
        action: WriteAction,
    },
    /// A write tool moved a file from `from` to `to`; the adapter reports the write at `to` too.
    FileMoved {
        from: String,
        to: String,
    },
    /// The user stopped the agent.
    Interrupted,
    /// A record type the adapter does not know; reported in source health.
    Unknown {
        record_type: String,
        /// Its structure keeps it out of the conversation, so it cannot add a turn, a prompt, a
        /// reply or a file write. Diagnostics list these records separately (ADR-0014).
        metadata: bool,
    },
}

/// Who wrote a user-role message's text that is not the user's own, as its recorded structure shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ContextOrigin {
    /// Context Catch generated for a handoff and the user reviewed.
    Relay,
    /// Task context explicitly identified as automated in a recorded conversation.
    Task,
}

impl ContextOrigin {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Relay => "relay",
            Self::Task => "task",
        }
    }
}

/// The facts one record carries about its session, plus its events.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParsedRecord {
    /// Only an explicit source signal can identify a progress update or a completed reply.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_stage: Option<crate::ChatReplyStage>,
    pub session_id: Option<String>,
    /// Authorship evidence shared by this record's prompt and image-input events. It does not
    /// change the classification of injected context, tool output or local controls.
    #[serde(default, skip_serializing_if = "crate::InputProvenance::is_legacy")]
    pub input: crate::InputProvenance,
    /// This source identifies an attached chat that is listed only after its own message exists.
    #[serde(default, skip_serializing_if = "is_false")]
    pub requires_message: bool,
    pub at: Option<Millis>,
    pub cwd: Option<String>,
    pub git_branch: Option<String>,
    /// The repository the agent recorded for the session, as its remote URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repository_url: Option<String>,
    /// The conversation this one was forked from, by the same agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub forked_from: Option<String>,
    pub agent_version: Option<String>,
    /// A previous adapter's wording of this prompt, derived from the same source record.
    #[serde(skip)]
    pub previous_prompt: Option<String>,
    pub events: Vec<Event>,
}

fn is_false(value: &bool) -> bool {
    !value
}
