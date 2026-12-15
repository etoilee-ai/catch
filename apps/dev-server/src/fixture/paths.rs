//! Fixture inputs stay in the repository corpus; destinations stay beneath the isolated home.

use std::io;
use std::path::{Component, Path, PathBuf};

pub fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures")
}

pub fn destination(path: &Path) -> io::Result<()> {
    if path.as_os_str().is_empty() || !path.components().all(|part| matches!(part, Component::Normal(_))) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "fixture destination must be a normal relative path",
        ));
    }
    Ok(())
}

pub fn source(path: &Path, fixtures: &Path) -> io::Result<PathBuf> {
    let resolved = path.canonicalize()?;
    if !resolved.starts_with(fixtures) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "fixture source must stay under fixtures/"));
    }
    Ok(resolved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn destinations_are_relative_nonempty_and_cannot_traverse_parents() {
        for path in ["", ".", "..", "../escape", "a/../../escape", "/absolute"] {
            assert!(destination(Path::new(path)).is_err(), "{path}");
        }
        assert!(destination(Path::new(".agent/sessions/a.jsonl")).is_ok());
        if cfg!(windows) {
            assert!(destination(Path::new(r"C:\outside")).is_err());
            assert!(destination(Path::new(r"\\server\share")).is_err());
        }
    }
}
