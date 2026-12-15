//! Catch decisions shared by engine queries and sync status.

use serde::{Deserialize, Serialize};

use crate::SourceDirectoryIssue;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, thiserror::Error)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "code", rename_all = "snake_case")]
pub enum EngineIssue {
    #[error("{agent} has no conversation {session_id}")]
    UnknownSession { agent: String, session_id: String },
    #[error("unclassified conversations are not a project")]
    NotAProject,
    #[error("a project cannot be merged into itself")]
    MergeIntoItself,
    #[error("{reason}")]
    SourceDirectory { reason: SourceDirectoryIssue },
    #[error("source processing failed: {reason:?}")]
    SourceFault { reason: QuarantineReason },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum QuarantineReason {
    ReaderPanic,
    ParserPanic,
    InvalidData,
    UnexpectedEof,
    /// Catch ended while reading this version, twice: a crash that unwinding cannot catch, such
    /// as a stack overflow or an aborted allocation.
    Crashed,
}
