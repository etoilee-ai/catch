//! Recorded writes behind an artifact preview, with on-demand changes from the original session.

use serde::{Deserialize, Serialize};

use crate::{AgentId, Millis};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ArtifactHistory {
    /// Most recent first; unknown times come last. Other worktrees are separate files.
    pub writes: Vec<ArtifactWrite>,
    pub left_out: u32,
    /// Older writes beyond the displayed limit.
    pub more: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ArtifactWrite {
    pub agent: AgentId,
    pub session_id: String,
    pub project_id: String,
    pub title: Option<String>,
    #[cfg_attr(feature = "specta", specta(type = Option<f64>))]
    pub at: Option<Millis>,
    pub action: ArtifactWriteAction,
    /// The path the tool reported, including a previous name before a recorded move.
    pub path: String,
    /// An indexed file id and sequence, as used by recorded history entries.
    pub record_id: String,
    /// The user's last main-thread prompt before this write; repeated for each write it concerns.
    pub prompt: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum ArtifactWriteAction {
    Created,
    Modified,
    Moved,
}

/// A bounded, masked excerpt of one recorded patch. The same record can touch multiple paths.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ArtifactChange {
    pub record_id: String,
    pub path: String,
    /// Counts cover the entire masked patch, even if only its beginning fits.
    pub added: u32,
    pub removed: u32,
    pub masked: bool,
    pub truncated: bool,
    /// Unified diff lines in source order, grouped by hunk.
    pub hunks: Vec<Vec<String>>,
}
