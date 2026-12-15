//! IPC composes the failures classified by each core owner with shell-only errors.

use catch_domain::shutdown::ShutdownError;
use catch_domain::{SystemText, WriteRefusal};
use catch_engine::EngineError;
use catch_engine::history::HistoryError;
use catch_engine::reads::ReadError;
use catch_engine::writer::{NoRecovery, WriteError};
use catch_store::StoreError;
use serde::Serialize;

#[derive(Debug, Serialize, specta::Type, thiserror::Error)]
#[serde(untagged)]
pub enum CommandError {
    #[error(transparent)]
    Read(#[from] ReadError),
    #[error(transparent)]
    Chat(#[from] catch_chat::ChatCallError),
    #[error(transparent)]
    Shell(#[from] ShellError),
    #[error(transparent)]
    Skill(#[from] catch_engine::agent_skill::SkillError),
    #[error(transparent)]
    TerminalCommand(#[from] catch_engine::terminal_command::TerminalCommandError),
}

#[derive(Debug, Serialize, specta::Type, thiserror::Error)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ShellError {
    #[error("{message}")]
    Failed { message: SystemText, retryable: bool },
    #[error("background task could not finish")]
    WorkerFailed,
    #[cfg_attr(
        not(any(target_os = "macos", windows)),
        expect(dead_code, reason = "the IPC contract stays the same on hosts without an updater")
    )]
    #[error("{detail}")]
    UpdateCheckFailed { detail: SystemText, retryable: bool },
    #[error("{path} is not a file Catch lists")]
    FileNotListed { path: String },
    #[error("{path}: {detail}")]
    FileIo { path: String, detail: SystemText },
    #[error("{program} exited with {status}: {stderr}")]
    LauncherExited { program: String, status: String, stderr: SystemText },
    #[error("only macOS protects folders")]
    PrivacySettingsUnavailable,
    /// A recovery was asked for while none is offered.
    #[error("no recovery is offered")]
    NoRecovery,
    /// Catch is stopping, or could not confirm that its background work exited.
    #[error("{reason}")]
    Shutdown { reason: ShutdownError },
    /// The file was moved or deleted after the agent wrote it (FR-19).
    #[error("{path} was moved or deleted")]
    FileMissing { path: String },
    /// macOS refuses Catch the protected folder the file is in (ADR-0011); System Settings changes it.
    #[error("macOS does not let Catch read the folder {path} is in")]
    FileNotAllowed { path: String },
    /// Its default app may run it, so it is not opened; it can still be shown in its folder.
    #[error("{path} may be a program, so Catch does not open it")]
    NotOpenable { path: String },
    /// The project was merged, excluded or forgotten after the UI read the list showing it.
    #[error("{path} is no longer a project Catch lists")]
    ProjectNotListed { path: String },
}

impl From<catch_chat::ChatError> for CommandError {
    fn from(error: catch_chat::ChatError) -> Self {
        match error.classify() {
            Ok(error) => error.into(),
            Err(error) => ReadError::from(error).into(),
        }
    }
}

impl From<StoreError> for CommandError {
    fn from(error: StoreError) -> Self {
        ReadError::from(error).into()
    }
}
impl From<EngineError> for CommandError {
    fn from(error: EngineError) -> Self {
        ReadError::from(error).into()
    }
}
impl From<WriteError> for CommandError {
    fn from(error: WriteError) -> Self {
        ReadError::from(error).into()
    }
}
impl From<HistoryError> for CommandError {
    fn from(error: HistoryError) -> Self {
        ReadError::from(error).into()
    }
}
impl From<WriteRefusal> for CommandError {
    fn from(reason: WriteRefusal) -> Self {
        ReadError::WriteRefused { reason }.into()
    }
}
impl From<NoRecovery> for CommandError {
    fn from(_: NoRecovery) -> Self {
        ShellError::NoRecovery.into()
    }
}
impl From<ShutdownError> for CommandError {
    fn from(reason: ShutdownError) -> Self {
        ShellError::Shutdown { reason }.into()
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use catch_domain::{SyncFailure, Unread};
    use std::path::PathBuf;

    #[test]
    fn shared_read_failures_keep_the_existing_ipc_shape() {
        use catch_engine::reads::ReadError;
        let io = StoreError::Io(std::io::Error::other("disk full"));
        let errors = [
            ReadError::NoDataYet,
            ReadError::SyncFailed { reason: SyncFailure::from(&io), retryable: true },
            ReadError::SourcesUnread {
                unread: Unread {
                    path: "sources".into(),
                    agent: "test".into(),
                    agents: vec!["test".into()],
                    problem: catch_domain::ReadProblem::System {
                        detail: SystemText::verbatim("permission denied"),
                    },
                    count: 1,
                    quarantined: false,
                    retried: true,
                },
            },
            ReadError::from(io),
            ReadError::from(EngineError::NotAProject),
            ReadError::from(EngineError::SourceDirectory(
                catch_domain::SourceDirectoryIssue::UnsupportedAgent,
            )),
        ];
        for error in errors {
            let shared = serde_json::to_value(&error).unwrap();
            let desktop = serde_json::to_value(CommandError::from(error)).unwrap();
            assert_eq!(desktop, shared);
        }
    }

    #[test]
    fn ipc_preserves_io_diagnostics_and_classifies_engine_failures() {
        let error = std::io::Error::from_raw_os_error(13);
        let command = CommandError::from(crate::commands::ShellError::Failed {
            message: (&error).into(),
            retryable: true,
        });
        assert_eq!(
            serde_json::to_value(command).unwrap(),
            serde_json::json!({"kind": "failed", "message": error.to_string(), "retryable": true})
        );

        let engine = EngineError::UnknownSession { agent: "agent".into(), session_id: "s1".into() };
        let sync = serde_json::to_value(SyncFailure::from(&engine)).unwrap();
        let command = serde_json::to_value(CommandError::from(engine)).unwrap();
        let reason = serde_json::json!({"code": "unknown_session", "agent": "agent", "session_id": "s1"});
        assert_eq!(sync, serde_json::json!({"code": "engine", "reason": reason}));
        assert_eq!(command, serde_json::json!({"kind": "engine", "reason": reason}));
    }

    #[test]
    fn terminal_store_errors_are_not_retryable_in_serialized_ipc() {
        let path = PathBuf::from("data");
        for error in [
            StoreError::NewerSchema { path: path.clone(), migration: "future".into() },
            StoreError::MigrationChanged { path: path.clone(), migration: "changed".into() },
            StoreError::Damaged { path },
            StoreError::RestartRequired,
            StoreError::Corrupt("invalid value".into()),
        ] {
            let ipc = serde_json::to_value(CommandError::from(EngineError::Store(error))).unwrap();
            assert_eq!(ipc["kind"], "store");
            assert_eq!(ipc["retryable"], false);
        }
        assert_eq!(
            serde_json::to_value(CommandError::from(StoreError::Missing("data".into()))).unwrap()["kind"],
            "no_data_yet"
        );
    }

    #[test]
    fn schema_failure_carries_the_same_facts_to_a_query_and_to_sync() {
        let error = StoreError::NewerSchema { path: "data/settings.db".into(), migration: "future".into() };
        let sync = serde_json::to_value(SyncFailure::from(&error)).unwrap();
        let command = serde_json::to_value(CommandError::from(error)).unwrap();
        assert_eq!(sync["code"], "store");
        assert_eq!(sync["reason"], command["reason"]);
        assert_eq!(command["reason"]["code"], "newer_schema");
        assert_eq!(command["reason"]["path"], "data/settings.db");
        assert_eq!(command["reason"]["migration"], "future");
    }

    #[test]
    fn temporary_store_failures_keep_their_retry_classification_through_other_use_cases() {
        let locked = || StoreError::Locked("data".into());
        for error in [
            CommandError::from(locked()),
            CommandError::from(catch_engine::open::OpenError::Store(locked())),
            CommandError::from(catch_chat::ChatError::Store(locked())),
            CommandError::from(StoreError::Io(std::io::ErrorKind::StorageFull.into())),
        ] {
            assert_eq!(serde_json::to_value(error).unwrap()["retryable"], true);
        }
    }
}
