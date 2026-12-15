//! Facts from checking whether Catch can start a native chat.

use serde::Serialize;

use crate::{ChatSetupIssue, SystemText};

/// Paths forwarded through the chat SDK's Unicode-only arguments and environment values.
#[derive(Debug, Clone, Copy, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum ChatSetupPath {
    Cli,
    SearchPath,
    Configuration,
    AdapterScript,
}

/// Known CLI launch facts that do not authorize installation or provider login.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum ChatCliLaunchProblem {
    NotExecutable,
    BrokenLauncher,
    MissingRuntime,
}

#[derive(Debug, Clone, Serialize, thiserror::Error)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "code", rename_all = "snake_case")]
pub enum ChatSetupFailure {
    #[error("The bundled {adapter} adapter is missing. Reinstall Catch.")]
    MissingAdapter { adapter: String },
    /// A developer override names no adapter file (nothing there, or a directory); reinstalling cannot fix it because the
    /// override still takes precedence.
    #[error(
        "{override_variable} points to {path}, which is not an adapter file. Fix or remove it, then restart Catch."
    )]
    MissingAdapterOverride { override_variable: String, path: String },
    #[error("The bundled {agent} adapter runtime is missing. Reinstall Catch.")]
    MissingRuntime { agent: String },
    #[error(
        "{program} was not found. Install and sign in to the agent's CLI, or set {override_variable} to its executable, then restart Catch."
    )]
    MissingCli { program: String, override_variable: String },
    #[error("CLI launcher {path} is unavailable ({problem:?})")]
    CliLaunch { path: String, problem: ChatCliLaunchProblem },
    #[error("CLI verification failed: {detail}")]
    CliVerification { detail: SystemText },
    #[error("{agent} CLI {version} is too old for native chat. Update to {minimum} or newer.")]
    OldCli { agent: String, version: String, minimum: String },
    #[error("Could not check the {agent} CLI version: {detail}")]
    VersionCheck { agent: String, detail: SystemText },
    #[error("{agent} CLI did not report its version in time. Check the installation and try again.")]
    VersionTimeout { agent: String },
    #[error("{agent} CLI --version exited with {status}. Check the installation.")]
    VersionExited { agent: String, status: String },
    #[error("Could not read the {agent} CLI version. Install {agent} CLI {minimum} or newer.")]
    VersionUnknown { agent: String, minimum: String },
    #[error(
        "The {field:?} path cannot be represented by the chat adapter. Use a Unicode path and try again."
    )]
    PathEncoding { field: ChatSetupPath },
}

impl ChatSetupFailure {
    /// Setup problems with a dedicated recovery prompt in the conversation.
    pub fn recovery(&self) -> Option<ChatSetupIssue> {
        match self {
            Self::MissingCli { .. } => Some(ChatSetupIssue::MissingCli),
            Self::OldCli { .. } => Some(ChatSetupIssue::OldCli),
            _ => None,
        }
    }
}
