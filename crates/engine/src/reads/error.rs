//! Typed failures of shared reads. Transport adapters preserve these classifications.

use catch_domain::{EngineIssue, SourceDirectoryIssue, StoreFailure, SyncFailure, Unread};
use catch_store::StoreError;
use serde::Serialize;

use crate::EngineError;
use crate::answers::{ReadFailure, Unanswered};
use crate::history::HistoryError;
use crate::writer::WriteError;

#[derive(Debug, Serialize, thiserror::Error)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ReadError {
    #[error("the change was not written: {reason:?}")]
    WriteRefused { reason: catch_domain::WriteRefusal },
    #[error("{reason}")]
    History { reason: catch_domain::HistoryIssue },
    #[error("no data yet")]
    NoDataYet,
    #[error("sync failed: {reason:?}")]
    SyncFailed { reason: SyncFailure, retryable: bool },
    #[error("some sources could not be read: {unread:?}")]
    SourcesUnread { unread: Unread },
    #[error("store failed: {reason:?}")]
    Store { reason: StoreFailure, retryable: bool },
    #[error("{reason}")]
    Engine { reason: EngineIssue },
    #[error("{reason}")]
    SourceDirectory { reason: SourceDirectoryIssue },
}

impl From<Unanswered> for ReadError {
    fn from(unanswered: Unanswered) -> Self {
        match unanswered {
            Unanswered::NoDataYet => Self::NoDataYet,
            Unanswered::SyncFailed { reason, retryable } => Self::SyncFailed { reason, retryable },
            Unanswered::SourcesUnread { unread } => Self::SourcesUnread { unread },
        }
    }
}

impl ReadFailure for ReadError {
    fn is_no_data_yet(&self) -> bool {
        matches!(self, Self::NoDataYet)
    }
}

impl From<StoreError> for ReadError {
    fn from(err: StoreError) -> Self {
        Self::from_store(&err)
    }
}

impl From<EngineError> for ReadError {
    fn from(err: EngineError) -> Self {
        match err.issue() {
            Err(err) => Self::from_store(err),
            Ok(EngineIssue::SourceDirectory { reason }) => Self::SourceDirectory { reason },
            Ok(reason) => Self::Engine { reason },
        }
    }
}

impl ReadError {
    fn from_store(err: &StoreError) -> Self {
        match err {
            StoreError::Missing(_) => Self::NoDataYet,
            err => Self::Store { retryable: err.retryable(), reason: err.into() },
        }
    }
}

impl From<WriteError> for ReadError {
    fn from(err: WriteError) -> Self {
        match err {
            WriteError::Refused(reason) => Self::WriteRefused { reason },
            WriteError::Failed(err) => err.into(),
        }
    }
}

impl From<HistoryError> for ReadError {
    fn from(err: HistoryError) -> Self {
        match err {
            HistoryError::Store(err) => err.into(),
            HistoryError::Unavailable(reason) => Self::History { reason },
        }
    }
}
