use super::{Library, atomic, directory, file_hash, hash, invalid};
use std::{fs, io, path::Path};

const TEXT: &[u8] = include_bytes!("guide.md");
const NAME: &str = "AGENTS.md";

/// An offline volume may leave a missing suffix. Validate the nearest existing directory
/// exactly as for a read, including when the missing suffix is below a redirected parent.
pub(crate) fn safe_skill_path(root: &Path) -> bool {
    if !root.is_absolute() || root.components().any(|part| part == std::path::Component::ParentDir) {
        return false;
    }
    for path in root.ancestors() {
        match fs::symlink_metadata(path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(_) => return false,
            Ok(_) if directory(path).is_err() => return false,
            Ok(_) if path != root => return true,
            Ok(_) => {
                return match fs::symlink_metadata(root.join(NAME)) {
                    Ok(meta) => meta.is_file(),
                    Err(e) => e.kind() == io::ErrorKind::NotFound,
                };
            }
        }
    }
    // No part of a disconnected drive is currently mounted.
    true
}

/// A blocked guide must not force a scan of every session on each unchanged sync.
pub(super) fn retry(data: &Path, root: &Path) -> super::Result<bool> {
    // Only the writer changes the root. A move invalidates this fast path before it starts.
    let mut pending = Library { root: root.to_owned(), ..Default::default() };
    let published = pending.ensure_guide();
    if pending.guide_pending {
        return Ok(false);
    }
    if let Some(mut lib) = super::load(data)?
        && lib.root == root
        && lib.guide_pending
    {
        if published {
            lib.guide = pending.guide;
        }
        lib.guide_pending = false;
        lib.save(data)?;
    }
    Ok(true)
}

impl Library {
    /// Settings report an unavailable guide separately. A conflict must never block conversation
    /// publication. Return whether to announce a new file even when its digest is unchanged.
    pub(super) fn ensure_guide(&mut self) -> bool {
        let result = self.publish_guide();
        self.guide_pending = result.is_err();
        result.unwrap_or_else(|error| {
            tracing::warn!(%error, "Markdown reading guide unavailable");
            false
        })
    }

    fn publish_guide(&mut self) -> io::Result<bool> {
        directory(&self.root)?;
        let path = self.root.join(NAME);
        match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_file() => return fs::File::open(path).map(|_| false),
            Ok(_) => return Err(invalid("expected a regular AGENTS.md in the library")),
            Err(error) if error.kind() == io::ErrorKind::NotFound => (),
            Err(error) => return Err(error),
        }
        atomic(&path, TEXT, false)?;
        self.guide = Some(hash(TEXT));
        Ok(true)
    }
}

/// After committing the new root, retire only an unchanged guide owned by this profile.
/// An offline old root or a changed file must not block the new library.
pub(super) fn retire(root: &Path, digest: Option<&str>) {
    let path = root.join(NAME);
    if let Some(digest) = digest
        && directory(root).is_ok()
        && fs::symlink_metadata(&path).is_ok_and(|m| m.is_file())
        && file_hash(&path).is_ok_and(|found| found == digest)
    {
        let _ = fs::remove_file(path);
    }
}

pub(crate) fn check(root: &Path) -> io::Result<()> {
    directory(root)?;
    let path = root.join(NAME);
    if !fs::symlink_metadata(&path)?.is_file() {
        return Err(invalid("expected a regular AGENTS.md in the library"));
    }
    fs::File::open(path).map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::markdown_library::{ensure_default, load, target};
    use crate::test_support::{add, dir, engine};

    #[test]
    fn guide_conflict_preserves_the_entry_and_allows_exports() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().canonicalize().unwrap();
        let data = home.join("data");
        let mut app = engine(&data, &home);
        app.store.finish_first_run(1).unwrap();
        ensure_default(&data).unwrap();
        let root = data.join("Catch Sessions");
        fs::create_dir(root.join(NAME)).unwrap();
        add(&mut app.store, &[("a", &dir(&home, "project"))]);
        app.sync().unwrap();
        assert!(target(&data, None, Some("claude-code"), Some("a")).unwrap().is_file());
        assert!(check(&root).is_err());
        assert!(app.markdown_current, "a guide retry must not require another full export");
        let manifest = data.join(super::super::MANIFEST);
        let held = data.join("held");
        fs::rename(&manifest, &held).unwrap();
        assert!(!app.sync().unwrap().changed);
        fs::rename(&held, &manifest).unwrap();
        fs::remove_dir(root.join(NAME)).unwrap();
        assert!(!app.sync().unwrap().changed);
        check(&root).unwrap();
        fs::remove_file(root.join(NAME)).unwrap();
        let mut notified = false;
        app.reconcile_markdown_until(|| false, || notified = true).unwrap();
        assert!(notified);
    }

    #[test]
    fn a_paused_move_replaces_a_user_supplied_guide_only_at_the_destination() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().canonicalize().unwrap();
        let data = home.join("data");
        let mut app = engine(&data, &home);
        app.store.finish_first_run(1).unwrap();
        ensure_default(&data).unwrap();
        let guide = data.join("Catch Sessions").join(NAME);
        fs::write(&guide, "personal notes").unwrap();
        app.reconcile_markdown().unwrap();
        assert!(load(&data).unwrap().unwrap().guide.is_none());
        app.edit(|edit| edit.set_markdown_generation(false)).unwrap();
        let dest = dir(&home, "external");
        app.edit(|edit| edit.move_markdown_library(&dest)).unwrap();
        assert_eq!(fs::read_to_string(guide).unwrap(), "personal notes");
        assert_eq!(fs::read(dest.join("Catch Sessions").join(NAME)).unwrap(), TEXT);
    }
}
