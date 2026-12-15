//! The facts a source directory chooser needs when the configured source cannot be used.

use serde::Serialize;

use crate::SystemText;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, thiserror::Error)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "code", rename_all = "snake_case")]
pub enum SourceDirectoryIssue {
    #[error("choose an absolute agent directory")]
    NotAbsolute,
    #[error("this agent has no supported session directory")]
    UnsupportedAgent,
    #[error("choose the {agent} configuration directory containing {}", .folders.join(" or "))]
    MissingSessions { agent: String, folders: Vec<String> },
    #[error("{path}: {detail}")]
    Unreadable { path: String, detail: SystemText },
}
