//! macOS: a link named after the command in `/usr/local/bin`, which is on the default `PATH` of
//! every shell (`/etc/paths`), pointing at the CLI inside the app bundle. Updates replace the
//! bundle in place, so the link follows them; moving the app leaves it pointing where the app was,
//! and adding again repairs it. Where the user cannot write, the change is made as an
//! administrator after macOS asks for one ([`Administrator`]).

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use catch_domain::{SystemText, TerminalCommandState};
use serde::{Deserialize, Serialize};

use super::{Placement, TerminalCommandError, Unread, changed};

/// Records the link Catch made, in the channel's data directory.
const RECORD: &str = "terminal-command.json";

/// A change to the link the user cannot make in its directory, made as an administrator.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Change<'a> {
    /// Creates `dir` if it does not exist and makes `link`, pointing at `target`.
    Link { dir: &'a Path, target: &'a Path, link: &'a Path },
    /// Points Catch's `link` at `target` instead.
    Relink { target: &'a Path, link: &'a Path },
    /// Deletes Catch's `link`.
    Unlink { link: &'a Path },
}

impl Change<'_> {
    fn link(&self) -> &Path {
        match self {
            Change::Link { link, .. } | Change::Relink { link, .. } | Change::Unlink { link } => link,
        }
    }
}

/// Whether the user let the change be made.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Granted {
    Done,
    /// The user closed the request without granting it; nothing was changed.
    Cancelled,
}

/// Makes a change as an administrator, asking the user for one first.
pub trait Administrator {
    fn make(&self, change: Change<'_>) -> Result<Granted, TerminalCommandError>;
}

/// The command as a link to the app's CLI in `dir`.
pub struct Links<A> {
    cli: PathBuf,
    dir: PathBuf,
    link: PathBuf,
    record: PathBuf,
    admin: A,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Record {
    link: PathBuf,
    target: PathBuf,
}

/// What has the command's name in the directory.
enum Found {
    Absent,
    /// The link Catch recorded, pointing at `target`.
    Catchs {
        target: PathBuf,
    },
    /// A link the user made that leads to this command.
    Theirs,
    Taken,
}

#[cfg(target_os = "macos")]
impl Links<Osascript> {
    /// The link in `/usr/local/bin`, recorded in `data_dir`.
    pub fn system(command: &str, cli: &Path, data_dir: &Path) -> Self {
        Self::new(command, cli, Path::new("/usr/local/bin"), data_dir, Osascript)
    }
}

impl<A: Administrator> Links<A> {
    /// The link named `command` in `dir` to `cli`, recorded in `data_dir`.
    pub fn new(command: &str, cli: &Path, dir: &Path, data_dir: &Path, admin: A) -> Self {
        Self {
            cli: cli.to_owned(),
            dir: dir.to_owned(),
            link: dir.join(command),
            record: data_dir.join(RECORD),
            admin,
        }
    }

    fn found(&self) -> Result<Found, Unread> {
        match fs::symlink_metadata(&self.link) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Found::Absent),
            Err(error) => return Err(unread(&self.link)(error)),
            Ok(metadata) if !metadata.file_type().is_symlink() => return Ok(Found::Taken),
            Ok(_) => {}
        }
        let target = fs::read_link(&self.link).map_err(unread(&self.link))?;
        if self.recorded()?.is_some_and(|record| record.link == self.link && record.target == target) {
            return Ok(Found::Catchs { target });
        }
        Ok(if leads_to(&self.link, &self.cli) { Found::Theirs } else { Found::Taken })
    }

    fn recorded(&self) -> Result<Option<Record>, Unread> {
        match fs::read(&self.record) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(unread(&self.record)(error)),
            // A record Catch cannot read back names no link of Catch's.
            Ok(bytes) => Ok(serde_json::from_slice(&bytes).ok()),
        }
    }

    fn write_record(&self, record: Option<&Record>) -> Result<(), TerminalCommandError> {
        let Some(record) = record else {
            return match fs::remove_file(&self.record) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => Err(failed(&self.record)(error)),
                _ => Ok(()),
            };
        };
        let bytes = serde_json::to_vec_pretty(record).expect("a record of paths serializes");
        let new = self.record.with_extension("json.new");
        fs::write(&new, bytes)
            .and_then(|()| fs::rename(&new, &self.record))
            .inspect_err(|_| drop(fs::remove_file(&new)))
            .map_err(failed(&self.record))
    }

    /// Records the link before making it, so a link Catch makes is never left unrecorded, and puts
    /// the earlier record back when the change is not made.
    fn record_then(&self, change: Change<'_>, before: Option<&Record>) -> Result<(), TerminalCommandError> {
        self.write_record(Some(&Record { link: self.link.clone(), target: self.cli.clone() }))?;
        let made = self.make(change);
        if !matches!(made, Ok(Granted::Done)) {
            drop(self.write_record(before));
        }
        made.map(drop)
    }

    /// An administrator is asked for only when the user cannot write the directory, which may not
    /// exist yet (it does not on a new Mac with Apple silicon).
    fn needs_admin(&self) -> bool {
        rustix::fs::access(&self.dir, rustix::fs::Access::WRITE_OK).is_err()
    }

    fn make(&self, change: Change<'_>) -> Result<Granted, TerminalCommandError> {
        if self.needs_admin() {
            return self.admin.make(change);
        }
        let made = match change {
            Change::Link { target, link, .. } => match std::os::unix::fs::symlink(target, link) {
                // Something took the name since it was read.
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => return Err(changed(link)),
                made => made,
            },
            // A new link renamed over the old one, so the command is never missing in between.
            Change::Relink { target, link } => {
                let new = link.with_extension("catch-new");
                std::os::unix::fs::symlink(target, &new)
                    .and_then(|()| fs::rename(&new, link))
                    .inspect_err(|_| drop(fs::remove_file(&new)))
            }
            Change::Unlink { link } => fs::remove_file(link),
        };
        made.map(|()| Granted::Done).map_err(failed(change.link()))
    }
}

impl<A: Administrator> Placement for Links<A> {
    fn cli(&self) -> &Path {
        &self.cli
    }

    fn location(&self) -> String {
        self.link.display().to_string()
    }

    fn state(&self) -> TerminalCommandState {
        match self.found() {
            Err(unread) => unread.into(),
            Ok(Found::Absent) => TerminalCommandState::Absent { needs_admin: self.needs_admin() },
            Ok(Found::Catchs { target }) if target == self.cli => TerminalCommandState::Added,
            Ok(Found::Catchs { .. }) => TerminalCommandState::Moved { needs_admin: self.needs_admin() },
            Ok(Found::Theirs) => TerminalCommandState::Theirs,
            Ok(Found::Taken) => TerminalCommandState::Taken,
        }
    }

    fn add(&self) -> Result<(), TerminalCommandError> {
        match self.found()? {
            Found::Theirs => Ok(()),
            Found::Catchs { target } if target == self.cli => Ok(()),
            Found::Taken => Err(changed(&self.link)),
            Found::Absent => {
                let change = Change::Link { dir: &self.dir, target: &self.cli, link: &self.link };
                self.record_then(change, None)
            }
            Found::Catchs { target } => {
                let before = Record { link: self.link.clone(), target };
                self.record_then(Change::Relink { target: &self.cli, link: &self.link }, Some(&before))
            }
        }
    }

    fn remove(&self) -> Result<(), TerminalCommandError> {
        match self.found()? {
            // A record left of a link that is gone.
            Found::Absent => self.write_record(None),
            Found::Theirs | Found::Taken => Err(changed(&self.link)),
            Found::Catchs { .. } => match self.make(Change::Unlink { link: &self.link })? {
                Granted::Done => self.write_record(None),
                Granted::Cancelled => Ok(()),
            },
        }
    }
}

fn failed(path: &Path) -> impl Fn(io::Error) -> TerminalCommandError + '_ {
    move |error| TerminalCommandError::Failed {
        path: path.display().to_string(),
        detail: SystemText::of(&error),
    }
}

fn unread(path: &Path) -> impl Fn(io::Error) -> Unread + '_ {
    move |error| Unread { path: path.display().to_string(), detail: SystemText::of(&error) }
}

/// Whether `link`, through any further links, reaches the file `cli` is.
fn leads_to(link: &Path, cli: &Path) -> bool {
    matches!((fs::canonicalize(link), fs::canonicalize(cli)), (Ok(reached), Ok(cli)) if reached == cli)
}

/// Asks macOS for an administrator with its own password dialog, then makes the change as root.
#[cfg(target_os = "macos")]
pub struct Osascript;

#[cfg(target_os = "macos")]
impl Administrator for Osascript {
    fn make(&self, change: Change<'_>) -> Result<Granted, TerminalCommandError> {
        // The paths go in as arguments that AppleScript quotes for the shell, so none of them is
        // read as shell syntax.
        let (shell, paths): (&str, Vec<&Path>) = match change {
            Change::Link { dir, target, link } => (
                r#""/bin/mkdir -p " & quoted form of item 1 of argv & " && /bin/ln -s " & quoted form of item 2 of argv & " " & quoted form of item 3 of argv"#,
                vec![dir, target, link],
            ),
            Change::Relink { target, link } => (
                r#""/bin/ln -sfh " & quoted form of item 1 of argv & " " & quoted form of item 2 of argv"#,
                vec![target, link],
            ),
            Change::Unlink { link } => (r#""/bin/rm " & quoted form of item 1 of argv"#, vec![link]),
        };
        let script = format!("do shell script {shell} with administrator privileges");
        let osascript = Path::new("/usr/bin/osascript");
        let output = std::process::Command::new(osascript)
            .args(["-e", "on run argv", "-e", &script, "-e", "end run"])
            .args(paths)
            .output()
            .map_err(failed(osascript))?;
        if output.status.success() {
            return Ok(Granted::Done);
        }
        let stderr = String::from_utf8_lossy(&output.stderr);
        // AppleScript's "User canceled": the user closed the password dialog.
        if stderr.contains("(-128)") {
            return Ok(Granted::Cancelled);
        }
        Err(TerminalCommandError::Failed {
            path: change.link().display().to_string(),
            detail: SystemText::verbatim(stderr.trim()),
        })
    }
}
