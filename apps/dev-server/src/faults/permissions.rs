//! Paths under the home made unreadable, as the system refuses a source on the user's machine.

use std::path::{Path, PathBuf};

/// Takes every permission from `paths` under `home`; an error when the system still reads them, as
/// it does for root, since a test would then wait for a failure that never shows.
#[cfg(unix)]
pub(super) fn refuse(home: &Path, paths: &[PathBuf]) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    for path in paths {
        let path = home.join(path);
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o000))
            .map_err(|err| format!("{}: {err}", path.display()))?;
        let readable =
            if path.is_dir() { std::fs::read_dir(&path).is_ok() } else { std::fs::File::open(&path).is_ok() };
        if readable {
            return Err(format!(
                "{} stays readable to this user; run the server as a regular user",
                path.display()
            ));
        }
    }
    Ok(())
}

#[cfg(not(unix))]
pub(super) fn refuse(_home: &Path, paths: &[PathBuf]) -> Result<(), String> {
    if paths.is_empty() { Ok(()) } else { Err("unreadable paths need a Unix system".into()) }
}

#[cfg(unix)]
pub(super) fn restore(home: &Path, paths: &[PathBuf]) {
    use std::os::unix::fs::PermissionsExt;
    for path in paths {
        let path = home.join(path);
        // Not `is_dir`: a directory without permissions still says what it is.
        let mode = if std::fs::metadata(&path).is_ok_and(|meta| meta.is_dir()) { 0o755 } else { 0o644 };
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode));
    }
}

#[cfg(not(unix))]
pub(super) fn restore(_home: &Path, _paths: &[PathBuf]) {}
