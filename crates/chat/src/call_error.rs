//! Wire failures of native-chat calls; transport adapters preserve the owner's classification.

use catch_domain::SystemText;
use catch_domain::shutdown::ShutdownError;

#[derive(Debug, thiserror::Error)]
pub enum ChatError {
    #[error(transparent)]
    Shutdown(#[from] ShutdownError),
    #[error("{0}")]
    Store(#[from] catch_store::StoreError),
    /// Diagnostic for background process and adapter failures surfaced through `ChatFailure`.
    #[error("{0}")]
    Message(String),
    #[error("Tool detail changed before it could be read.")]
    DetailChanged,
    #[error(transparent)]
    Issue(#[from] catch_domain::ChatIssue),
    #[error(transparent)]
    History(#[from] catch_domain::HistoryIssue),
    #[error("File reference unavailable: {0:?}")]
    FileReference(catch_domain::ChatFileIssue),
    #[error(transparent)]
    Setup(#[from] catch_domain::ChatSetupFailure),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    JoinPaths(#[from] std::env::JoinPathsError),
    #[error("could not run git: {0}")]
    GitIo(#[source] std::io::Error),
    #[error("{0}")]
    GitExited(String),
    #[error("Working directory is missing: {0}")]
    MissingDirectory(String),
    #[error("Conversation has no working directory.")]
    NoDirectory,
}

impl From<catch_domain::ChatFileIssue> for ChatError {
    fn from(issue: catch_domain::ChatFileIssue) -> Self {
        Self::FileReference(issue)
    }
}

#[derive(Debug, serde::Serialize, thiserror::Error)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ChatCallError {
    #[error("{message}")]
    Failed { message: SystemText, retryable: bool },
    #[error("background task could not finish")]
    WorkerFailed,
    /// Catch is stopping, or could not confirm that its background work exited.
    #[error("{reason}")]
    Shutdown { reason: ShutdownError },
    #[error("working directory unavailable")]
    ChatDirectory { path: Option<String> },
    #[error("{reason}")]
    History { reason: catch_domain::HistoryIssue },
    #[error("{reason}")]
    ChatIssue { reason: catch_domain::ChatIssue },
    #[error("{reason}")]
    ChatSetup { reason: catch_domain::ChatSetupFailure },
    #[error("{detail}")]
    ChatJson { detail: SystemText },
    #[error("{detail}")]
    ChatPath { detail: SystemText },
    #[error("could not run git: {detail}")]
    ChatGitIo { detail: SystemText },
    #[error("{detail}")]
    ChatGitExited { detail: SystemText },
    #[error("file reference unavailable: {reason:?}")]
    ChatReference { reason: catch_domain::ChatFileIssue },
    #[error("tool detail changed")]
    ChatDetailChanged,
}

impl ChatError {
    /// Store failures are classified by the shared read owner, without coupling chat to the engine.
    pub fn classify(self) -> Result<ChatCallError, catch_store::StoreError> {
        Ok(match self {
            ChatError::Store(error) => return Err(error),
            ChatError::DetailChanged => ChatCallError::ChatDetailChanged,
            ChatError::Issue(reason) => ChatCallError::ChatIssue { reason },
            ChatError::History(reason) => ChatCallError::History { reason },
            ChatError::FileReference(reason) => ChatCallError::ChatReference { reason },
            ChatError::MissingDirectory(path) => ChatCallError::ChatDirectory { path: Some(path) },
            ChatError::NoDirectory => ChatCallError::ChatDirectory { path: None },
            ChatError::Shutdown(reason) => ChatCallError::Shutdown { reason },
            ChatError::Setup(reason) => ChatCallError::ChatSetup { reason },
            ChatError::Io(error) => ChatCallError::Failed { message: (&error).into(), retryable: false },
            ChatError::Json(error) => ChatCallError::ChatJson { detail: SystemText::of(&error) },
            ChatError::JoinPaths(error) => ChatCallError::ChatPath { detail: SystemText::of(&error) },
            ChatError::GitIo(error) => ChatCallError::ChatGitIo { detail: (&error).into() },
            ChatError::GitExited(detail) => {
                ChatCallError::ChatGitExited { detail: SystemText::verbatim(detail) }
            }
            ChatError::Message(_) => ChatCallError::WorkerFailed,
        })
    }
}

impl From<catch_cli_maintenance::Error> for ChatError {
    fn from(error: catch_cli_maintenance::Error) -> Self {
        use catch_cli_maintenance::Error;
        match error {
            Error::Shutdown(err) => Self::Shutdown(err),
            Error::Context { source, .. } | Error::InstallContext { source, .. } => Self::from(*source),
            Error::Probe(err) => {
                use catch_cli_maintenance::CliProbeError as External;
                use catch_domain::ChatSetupFailure as Local;
                Self::Setup(match err {
                    External::MissingCli { program, override_variable } => {
                        Local::MissingCli { program, override_variable }
                    }
                    External::VersionCheck { agent, detail } => Local::VersionCheck { agent, detail },
                    External::VersionTimeout { agent } => Local::VersionTimeout { agent },
                    External::VersionExited { agent, status } => Local::VersionExited { agent, status },
                    External::VersionInvalid { ref agent }
                    | External::VersionOutputTooLarge { ref agent, .. } => {
                        Local::VersionCheck { agent: agent.clone(), detail: SystemText::of(&err) }
                    }
                })
            }
            Error::Io(err) => Self::Io(err),
            Error::DesktopVerification(diagnostic) => {
                Self::Setup(catch_domain::ChatSetupFailure::CliVerification {
                    detail: SystemText::verbatim(format!("{diagnostic:?}")),
                })
            }
            error @ Error::BrokenLauncher { .. } => Self::Io(std::io::Error::other(error)),
            Error::JoinPaths(err) => Self::JoinPaths(err),
            other => Self::Message(other.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn desktop_verification_keeps_the_diagnostic_in_a_call_failure() {
        use catch_cli_maintenance::{
            DesktopDiagnostic, DesktopVerificationStage, DesktopVerificationTarget, Error, Stage,
        };
        let diagnostic = DesktopDiagnostic {
            target: DesktopVerificationTarget::Native,
            stage: DesktopVerificationStage::SignatureValidation,
            os_status: Some(-67061),
        };
        let wire = serde_json::to_value(
            ChatError::from(Error::DesktopVerification(diagnostic).at_stage(Stage::Verify))
                .classify()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(wire["kind"], "chat_setup");
        assert_eq!(wire["reason"]["code"], "cli_verification");
        let detail = wire["reason"]["detail"].as_str().unwrap();
        assert!(detail.contains("Native"));
        assert!(detail.contains("SignatureValidation"));
        assert!(detail.contains("-67061"));
    }

    #[test]
    fn broken_launcher_keeps_paths_and_the_os_diagnostic() {
        use catch_cli_maintenance::Error;
        let error = Error::BrokenLauncher {
            launcher: "/test/bin/launcher".into(),
            entry: "/test/package/missing-entry".into(),
            source: std::io::Error::new(std::io::ErrorKind::NotFound, "package entry is absent"),
        };
        let detail = error.to_string();
        let wire = serde_json::to_value(ChatError::from(error).classify().unwrap()).unwrap();
        assert_eq!(wire, json!({"kind":"failed", "message":detail, "retryable":false}));
    }

    #[test]
    fn installer_context_keeps_cleanup_and_probe_recovery_codes() {
        use catch_cli_maintenance::{CliProbeError, Error, InstallDiagnostic, InstallStep, Stage};
        use catch_domain::shutdown::ShutdownError;
        let cases = [
            (Error::Shutdown(ShutdownError::Unconfirmed), json!({"kind":"shutdown", "reason":"unconfirmed"})),
            (
                Error::Probe(CliProbeError::VersionTimeout { agent: "test agent".into() }),
                json!({"kind":"chat_setup", "reason":{"code":"version_timeout", "agent":"test agent"}}),
            ),
        ];
        for (source, expected) in cases {
            let contextual = Error::InstallContext {
                diagnostic: InstallDiagnostic {
                    step: InstallStep::VerifyInstallation,
                    tool: None,
                    exit_code: None,
                    transfer_id: None,
                    installer_exit_code: None,
                },
                source: Box::new(source.at_stage(Stage::Verify)),
            }
            .at_stage(Stage::Install);
            let wire = serde_json::to_value(ChatError::from(contextual).classify().unwrap()).unwrap();
            assert_eq!(wire, expected, "installer diagnostics must retain the underlying recovery code");
        }
    }

    #[test]
    fn probe_failures_without_a_host_minimum_keep_the_system_diagnostic() {
        use catch_cli_maintenance::CliProbeError;
        for probe in [
            CliProbeError::VersionInvalid { agent: "test agent".into() },
            CliProbeError::VersionOutputTooLarge { agent: "test agent".into(), limit: 1024 },
        ] {
            let detail = probe.to_string();
            let wire = serde_json::to_value(
                ChatError::from(catch_cli_maintenance::Error::Probe(probe)).classify().unwrap(),
            )
            .unwrap();
            assert_eq!(wire["reason"]["code"], "version_check");
            assert_eq!(wire["reason"]["detail"], detail);
            assert!(wire["reason"].get("minimum").is_none());
        }
    }

    #[test]
    fn classified_chat_errors_preserve_wire_codes_and_system_details() {
        let cases = [
            (ChatError::NoDirectory, json!({"kind":"chat_directory", "path":null})),
            (ChatError::MissingDirectory("/gone".into()), json!({"kind":"chat_directory", "path":"/gone"})),
            (ChatError::DetailChanged, json!({"kind":"chat_detail_changed"})),
            (
                ChatError::History(catch_domain::HistoryIssue::OutputChanged),
                json!({"kind":"history", "reason":{"code":"output_changed"}}),
            ),
            (ChatError::Message("worker diagnostic".into()), json!({"kind":"worker_failed"})),
            (
                ChatError::GitExited("git diagnostic".into()),
                json!({"kind":"chat_git_exited", "detail":"git diagnostic"}),
            ),
            (
                ChatError::Io(std::io::Error::other("disk full")),
                json!({"kind":"failed", "message":"disk full", "retryable":false}),
            ),
            (
                ChatError::GitIo(std::io::Error::other("no git")),
                json!({"kind":"chat_git_io", "detail":"no git"}),
            ),
        ];
        for (error, expected) in cases {
            assert_eq!(serde_json::to_value(error.classify().unwrap()).unwrap(), expected);
        }
        let missing = ChatError::Store(catch_store::StoreError::Missing("data".into()));
        assert!(matches!(missing.classify(), Err(catch_store::StoreError::Missing(_))));
    }
}
