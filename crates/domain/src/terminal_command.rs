use serde::{Deserialize, Serialize};

use crate::SystemText;

/// What settings show of the channel's command on `PATH` (ADR-0015 §3).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct TerminalCommand {
    pub command: String,
    /// Whether this app carries that command's CLI. Without it there is nothing to put on `PATH`
    /// and `state` is `absent`.
    pub cli_included: bool,
    /// Where the command goes: the link on macOS, the folder added to the user's `Path` on Windows.
    pub location: String,
    pub state: TerminalCommandState,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TerminalCommandState {
    /// Not there. `needs_admin`: adding it asks for an administrator, as the user cannot write
    /// where it goes.
    Absent { needs_admin: bool },
    /// Catch added it and can remove it.
    Added,
    /// The user's own link or `Path` entry, which already leads to this command; Catch leaves it.
    Theirs,
    /// Something else has the command's name where it goes, which Catch does not replace.
    Taken,
    /// Catch's link, left pointing where the app was before it moved; adding again repairs it.
    Moved { needs_admin: bool },
    /// `path` could not be read, so whose it is cannot be told and Catch changes nothing there.
    /// `detail` is the system's words.
    Unreadable { path: String, detail: SystemText },
}
