use serde::{Deserialize, Serialize};

use crate::{AgentId, Millis, QuarantineReason, SystemText};

/// Renderer health observations contain no error payloads or conversation content.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum UiHealth {
    Ready,
    Responsive,
    RenderFailed,
}

/// The page the window showed, so a render failure says where it happened.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum UiPage {
    Home,
    Projects,
    Artifacts,
    Prompts,
    Search,
    Settings,
}

/// A name and how often it occurs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Counted {
    pub name: String,
    pub count: u32,
}

/// Why a source file or directory could not be read: either the system's words or Catch's code.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "code", rename_all = "snake_case")]
pub enum ReadProblem {
    /// The system could not read it, in its own words.
    System { detail: SystemText },
    /// Catch set the file aside after it could not read it; it is read again once fixed and the
    /// user retries or rescans.
    Isolated { reason: QuarantineReason },
}

/// A file or directory of a source that could not be read, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Unreadable {
    pub path: String,
    pub problem: ReadProblem,
    #[serde(default)]
    pub permission_denied: bool,
}

/// What one agent's sources look like (PRD FR-07, FR-08).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct SourceHealth {
    pub agent: AgentId,
    pub files: u32,
    pub sessions: u32,
    /// The agent versions that wrote its conversations, most conversations first.
    pub versions: Vec<Counted>,
    /// Unrecognized records that may carry conversation content, most frequent first.
    /// Both unknown counts are for local diagnostics, independent of file read failures (ADR-0014).
    pub unknown_records: Vec<Counted>,
    /// Unrecognized metadata outside the conversation, most frequent first.
    pub unknown_metadata: Vec<Counted>,
    /// When a sync last read all of its files since Catch started.
    #[cfg_attr(feature = "specta", specta(type = Option<f64>))]
    pub last_synced: Option<Millis>,
    /// When a sync last read all of its files, the app's or `catch sync`, kept with what it read
    /// across restarts.
    #[cfg_attr(feature = "specta", specta(type = Option<f64>))]
    pub last_complete_sync: Option<Millis>,
    /// What the latest sync could not read.
    pub unreadable: Vec<Unreadable>,
}

/// A directory where an agent keeps its sessions, and whether it is on this computer. The first
/// run shows these so the user knows what Catch reads, and why it found nothing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct SourceLocation {
    pub agent: AgentId,
    pub path: String,
    pub status: LocationStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LocationStatus {
    Found,
    /// Nothing is there, or something that is not a directory, where no agent keeps sessions.
    Missing,
    /// The system could not say whether it is there, such as when a parent denies access; it may
    /// hold sessions, so it is not reported as missing.
    Unreadable {
        reason: SystemText,
        #[serde(default)]
        permission_denied: bool,
    },
}
