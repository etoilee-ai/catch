//! Facts for reporting a recorded conversation that could not be read completely.

use serde::{Deserialize, Serialize};

use crate::SystemText;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "code", rename_all = "snake_case")]
pub enum HistoryIssue {
    #[error("original output is unavailable or changed")]
    OutputChanged,
    #[error("conversation is no longer indexed")]
    ConversationRemoved,
    #[error("history reader is unavailable for {agent}")]
    AdapterUnavailable { agent: String },
    #[error("history exceeds the returned-entry budget")]
    ReadLimit,
    #[error("the child conversation is no longer linked to the parent")]
    BranchDetached,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "code", rename_all = "snake_case")]
pub enum ArchivedHistory {
    SourceMissing,
    SourceUnreadable { detail: SystemText },
    SourcePermissionDenied { detail: SystemText },
    BranchChanged,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum HistoryNotice {
    Archive { reason: ArchivedHistory },
    Replay { reason: HistoryIssue },
    ReplayLimit { archived: Option<ArchivedHistory> },
}

impl HistoryNotice {
    /// The fixed notice size plus the strings retained by it.
    pub fn memory_bytes(&self) -> usize {
        let owned = match self {
            Self::Replay { reason: HistoryIssue::AdapterUnavailable { agent } } => agent.len(),
            Self::Archive {
                reason:
                    ArchivedHistory::SourcePermissionDenied { detail }
                    | ArchivedHistory::SourceUnreadable { detail },
            }
            | Self::ReplayLimit {
                archived:
                    Some(
                        ArchivedHistory::SourcePermissionDenied { detail }
                        | ArchivedHistory::SourceUnreadable { detail },
                    ),
            } => detail.as_str().len(),
            _ => 0,
        };
        std::mem::size_of::<Self>() + owned
    }
}

/// A conditional history refresh. The renderer reuses its exact prior value when unchanged.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ChatHistoryResponse {
    Changed { revision: String, history: Box<crate::ChatHistory> },
    Unchanged,
}
