//! Putting the channel's command on `PATH` when the user asks in settings, reading whether it is
//! there and removing it (ADR-0015 §3). On macOS it is a link in `/usr/local/bin` to the CLI in the
//! app bundle ([`Links`]); on Windows the CLI's folder in the user's `Path` ([`UserPath`]).
//!
//! It is the one place Catch changes how every program on the computer finds commands, so it
//! changes only what it added: Catch records the link or entry it adds before adding it, and
//! removes only one it recorded. A link or entry the user made that already leads to this command
//! is theirs, and anything else of the command's name is reported, never replaced.

use std::path::Path;
use std::{fs, io};

use catch_domain::{SystemText, TerminalCommand, TerminalCommandState};
use serde::Serialize;

use crate::open::{self, Action, Launch, OpenError, Os};

#[cfg(unix)]
mod links;
#[cfg(any(windows, test))]
mod path_entries;
#[cfg(windows)]
mod user_path;

#[cfg(target_os = "macos")]
pub use links::Osascript;
#[cfg(unix)]
pub use links::{Administrator, Change, Granted, Links};
#[cfg(windows)]
pub use user_path::UserPath;

/// Why the command could not be added or removed; the UI words each kind.
#[derive(Debug, Serialize, thiserror::Error)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind")]
pub enum TerminalCommandError {
    /// This build carries no CLI to put on `PATH`.
    #[serde(rename = "terminal_command_not_included")]
    #[error("this build of Catch does not include its command")]
    NotIncluded,
    /// What is at `path` is no longer what settings showed: something else took the command's
    /// name, or what Catch added was replaced. Nothing was changed.
    #[serde(rename = "terminal_command_changed")]
    #[error("{path} changed since it was read; nothing was changed")]
    Changed { path: String },
    #[serde(rename = "terminal_command_failed")]
    #[error("{path}: {detail}")]
    Failed { path: String, detail: SystemText },
}

/// Where a platform puts the command, and how it reads and changes it there.
pub trait Placement {
    /// The CLI the app carries (ADR-0015 §1).
    fn cli(&self) -> &Path;
    /// What settings show as where the command goes.
    fn location(&self) -> String;
    fn state(&self) -> TerminalCommandState;
    /// Adds the command, or repairs Catch's link the app moved away from. Adding what is already
    /// there, Catch's or the user's, changes nothing.
    fn add(&self) -> Result<(), TerminalCommandError>;
    /// Removes what Catch added; removing what is not there changes nothing.
    fn remove(&self) -> Result<(), TerminalCommandError>;
}

/// What settings show. A build without the CLI offers nothing to add.
pub fn overview(place: &impl Placement, command: &str) -> TerminalCommand {
    let cli_included = place.cli().is_file();
    let state =
        if cli_included { place.state() } else { TerminalCommandState::Absent { needs_admin: false } };
    TerminalCommand { command: command.to_owned(), cli_included, location: place.location(), state }
}

pub fn add(place: &impl Placement) -> Result<(), TerminalCommandError> {
    if !place.cli().is_file() {
        return Err(TerminalCommandError::NotIncluded);
    }
    place.add()
}

pub fn remove(place: &impl Placement) -> Result<(), TerminalCommandError> {
    place.remove()
}

/// Shows where the command goes selected in Finder or File Explorer, such as something else of its
/// name that Catch does not replace; nothing is opened through it.
pub fn reveal(place: &impl Placement) -> Result<(), OpenError> {
    open::run(&shown(Path::new(&place.location()), Os::current())?)
}

/// The entry itself is what the user moves, so a link counts whatever it leads to. File managers
/// select only what resolves: a link whose target is gone is shown by opening its folder.
fn shown(location: &Path, os: Os) -> Result<Launch, OpenError> {
    let path = || location.display().to_string();
    match fs::symlink_metadata(location) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Err(OpenError::Missing(path())),
        Err(error) => Err(OpenError::Io { path: path(), detail: (&error).into() }),
        Ok(_) if location.exists() => Ok(open::launch(location, Action::Reveal, os)),
        Ok(_) => Ok(open::launch(location.parent().unwrap_or(location), Action::Open, os)),
    }
}

fn changed(path: &Path) -> TerminalCommandError {
    TerminalCommandError::Changed { path: path.display().to_string() }
}

/// `path` could not be read while telling whose the command is.
struct Unread {
    path: String,
    detail: SystemText,
}

impl From<Unread> for TerminalCommandError {
    fn from(Unread { path, detail }: Unread) -> Self {
        TerminalCommandError::Failed { path, detail }
    }
}

impl From<Unread> for TerminalCommandState {
    fn from(Unread { path, detail }: Unread) -> Self {
        TerminalCommandState::Unreadable { path, detail }
    }
}

#[cfg(test)]
mod tests;
