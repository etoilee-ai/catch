use serde::{Deserialize, Serialize};

/// A terminal Catch can open a conversation in to continue it (NFR-11; Warp and Ghostty follow
/// once their launch is checked on a Mac).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum Terminal {
    /// macOS Terminal.
    AppleTerminal,
    Iterm2,
    WindowsTerminalPowershell,
    WindowsTerminalCmd,
}

impl Terminal {
    pub const ALL: [Self; 4] =
        [Self::AppleTerminal, Self::Iterm2, Self::WindowsTerminalPowershell, Self::WindowsTerminalCmd];

    /// The name the serialised form uses, also accepted on the command line.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::AppleTerminal => "apple_terminal",
            Self::Iterm2 => "iterm2",
            Self::WindowsTerminalPowershell => "windows_terminal_powershell",
            Self::WindowsTerminalCmd => "windows_terminal_cmd",
        }
    }
}

impl std::str::FromStr for Terminal {
    type Err = String;

    fn from_str(name: &str) -> Result<Self, String> {
        Self::ALL.into_iter().find(|t| t.as_str() == name).ok_or_else(|| {
            let names: Vec<_> = Self::ALL.iter().map(|t| t.as_str()).collect();
            format!("unknown terminal {name}; use one of {}", names.join(", "))
        })
    }
}

/// Why a conversation could not be reopened in its agent. Each asks for a different next step,
/// and none pretends the conversation opened (FR-17).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ResumeFailure {
    /// The agent cannot reopen a conversation (FR-24); copying its context still works.
    Unsupported,
    /// The conversation never recorded where it ran.
    NoDirectory,
    /// The directory the conversation ran in was moved or deleted.
    DirectoryMissing { cwd: String },
    /// The agent's command is not installed, or the user's shell cannot find it.
    CommandMissing { program: String },
    /// Command Prompt would change `word` (a program path or argument) before running it, so the
    /// command was not started there; PowerShell runs it as written.
    CannotRunInCommandPrompt { word: String },
    /// The terminal did not open; `reason` is what the system said.
    TerminalFailed { reason: String },
}

/// The reason and next step, for the command line; the UI words its own.
impl std::fmt::Display for ResumeFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unsupported => {
                write!(f, "this agent cannot reopen a conversation; copy its context instead")
            }
            Self::NoDirectory => write!(f, "the conversation recorded no directory to reopen it in"),
            Self::DirectoryMissing { cwd } => {
                write!(
                    f,
                    "{cwd} was moved or deleted; find it, or start anew with the conversation's context"
                )
            }
            Self::CommandMissing { program } => {
                write!(f, "`{program}` is not installed, or your shell cannot find it on its PATH")
            }
            Self::CannotRunInCommandPrompt { word } => {
                write!(f, "Command Prompt cannot run `{word}` as written; choose PowerShell instead")
            }
            Self::TerminalFailed { reason } => write!(f, "the terminal did not open: {reason}"),
        }
    }
}
