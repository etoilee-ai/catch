//! Record which authoritative files did not exist before a multi-database initialization.

#[cfg(unix)]
use std::fs::File;
use std::fs::OpenOptions;
use std::io::Write as _;
use std::path::{Path, PathBuf};

use crate::{ARCHIVE, Result, SETTINGS, StoreError};

const STATE: &str = "profile-state";

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Phase {
    Fresh,
    Settings,
    Complete,
}

pub(crate) struct Initialization {
    path: PathBuf,
    phase: Option<Phase>,
}

impl Initialization {
    pub(super) fn read(dir: &Path) -> Result<Self> {
        let path = dir.join(STATE);
        let phase = match std::fs::read(&path) {
            Ok(bytes) => Some(match bytes.as_slice() {
                b"fresh---\n" => Phase::Fresh,
                b"settings\n" => Phase::Settings,
                b"complete\n" => Phase::Complete,
                _ => return Err(StoreError::Damaged { path }),
            }),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.into()),
        };
        Ok(Self { path, phase })
    }

    pub(super) fn untracked(&self) -> bool {
        self.phase.is_none()
    }

    pub(super) fn permits_empty(&self, file: &str) -> bool {
        matches!(
            (self.phase, file),
            (Some(Phase::Fresh), ARCHIVE | SETTINGS) | (Some(Phase::Settings), SETTINGS)
        )
    }

    /// Persist permission before any schema changes. No business writer has been returned yet.
    pub(super) fn start(&mut self, phase: Phase) -> Result<()> {
        self.publish(match phase {
            Phase::Fresh => b"fresh---\n",
            Phase::Settings => b"settings\n",
            Phase::Complete => unreachable!(),
        })?;
        self.phase = Some(phase);
        Ok(())
    }

    pub(crate) fn complete(self) -> Result<()> {
        if matches!(self.phase, Some(Phase::Fresh | Phase::Settings)) {
            self.publish(b"complete\n")?;
        }
        Ok(())
    }

    fn publish(&self, bytes: &[u8]) -> Result<()> {
        let staged = self.path.with_extension("next");
        // Only the lock-holding writer uses this staging path. A process may have stopped before
        // publishing it; the complete current marker, if any, remains the authority.
        match std::fs::remove_file(&staged) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        let mut file = OpenOptions::new().create_new(true).write(true).open(&staged)?;
        #[cfg(test)]
        crash_at(bytes, "created");
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        #[cfg(test)]
        crash_at(bytes, "synced");
        // Same-directory rename publishes a complete state atomically, including replacement on
        // Windows. A crash before it leaves the previous permission intact and safe to resume.
        std::fs::rename(&staged, &self.path)?;
        #[cfg(test)]
        crash_at(bytes, "published");
        #[cfg(unix)]
        File::open(self.path.parent().expect("profile directory"))?.sync_all()?;
        Ok(())
    }
}

#[cfg(test)]
fn crash_at(bytes: &[u8], point: &str) {
    let phase = if bytes == b"complete\n" { "complete" } else { "initializing" };
    if std::env::var("CATCH_TEST_PROFILE_STATE_STEP").is_ok_and(|step| step == format!("{phase}:{point}")) {
        std::process::exit(77);
    }
}

#[cfg(test)]
mod tests;
