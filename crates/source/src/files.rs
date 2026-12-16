//! Source IO under the caller's access policy. A scheduled helper never inherits foreground TCC
//! consent: it admits local paths below home, without protected folders or any symlink traversal.

use std::fs::{File, Metadata};
use std::io;
use std::path::{Path, PathBuf};

#[cfg(all(test, unix))]
mod isolation_tests;

#[derive(Clone, Default)]
pub struct SourceFiles {
    home: Option<PathBuf>,
    base: Option<PathBuf>,
    permitted: Option<std::sync::Arc<dyn Fn() -> bool + Send + Sync>>,
}

pub struct SourceEntry {
    pub path: PathBuf,
    pub metadata: Metadata,
}

impl SourceFiles {
    pub fn background(
        home: &Path,
        base: Option<&Path>,
        permitted: std::sync::Arc<dyn Fn() -> bool + Send + Sync>,
    ) -> Self {
        Self { home: Some(home.to_path_buf()), base: base.map(Path::to_path_buf), permitted: Some(permitted) }
    }

    fn check_revocation(&self) -> io::Result<()> {
        if self.permitted.as_ref().is_some_and(|permitted| !permitted()) {
            return Err(io::Error::new(io::ErrorKind::Interrupted, "background collection stopped"));
        }
        Ok(())
    }

    pub fn open(&self, path: &Path) -> io::Result<File> {
        self.check_revocation()?;
        match &self.home {
            None => {
                crate::assert_test_source_path(path);
                File::open(path)
            }
            Some(home) => {
                let resolved;
                let access = if path.is_absolute() {
                    path
                } else {
                    let base = self.base.as_deref().filter(|base| base.is_absolute()).ok_or_else(denied)?;
                    resolved = base.join(path);
                    &resolved
                };
                crate::assert_test_source_path(access);
                restricted_open(home, access)
            }
        }
    }

    pub fn metadata(&self, path: &Path) -> io::Result<Metadata> {
        match &self.home {
            None => {
                crate::assert_test_source_path(path);
                std::fs::metadata(path)
            }
            Some(_) => self.open(path)?.metadata(),
        }
    }

    pub fn exists(&self, path: &Path) -> io::Result<bool> {
        match self.metadata(path) {
            Ok(_) => Ok(true),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error),
        }
    }

    /// Failed admission is a failed source read, never an empty or complete scan.
    pub fn entries(&self, path: &Path, found: &mut crate::Discovery) -> Vec<SourceEntry> {
        let paths = match self.list(path) {
            Ok(paths) => paths,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Vec::new(),
            Err(error) => {
                found.failures.push((path.to_path_buf(), error));
                return Vec::new();
            }
        };
        paths
            .into_iter()
            .filter_map(|entry| match entry {
                Ok(path) => match self.metadata(&path).or_else(|error| {
                    // Foreground adapters can ignore links whose targets cannot be inspected.
                    if self.home.is_none() { std::fs::symlink_metadata(&path) } else { Err(error) }
                }) {
                    Ok(metadata) => Some(SourceEntry { path, metadata }),
                    Err(error) if self.home.is_none() && error.kind() == io::ErrorKind::NotFound => None,
                    Err(error) => {
                        found.failures.push((path, error));
                        None
                    }
                },
                Err(error) => {
                    found.failures.push((path.to_path_buf(), error));
                    None
                }
            })
            .collect()
    }

    fn list(&self, path: &Path) -> io::Result<Vec<io::Result<PathBuf>>> {
        if self.home.is_none() {
            crate::assert_test_source_path(path);
            return Ok(std::fs::read_dir(path)?.map(|entry| entry.map(|entry| entry.path())).collect());
        }
        #[cfg(unix)]
        {
            let file = self.open(path)?;
            let mut dir = rustix::fs::Dir::read_from(&file)?;
            let mut entries = Vec::new();
            for entry in &mut dir {
                match entry {
                    Ok(entry) => {
                        use std::os::unix::ffi::OsStrExt;
                        let name = entry.file_name().to_bytes();
                        if name != b"." && name != b".." {
                            entries.push(Ok(path.join(std::ffi::OsStr::from_bytes(name))));
                        }
                    }
                    Err(error) => entries.push(Err(error.into())),
                }
            }
            Ok(entries)
        }
        #[cfg(not(unix))]
        {
            // Directory discovery must observe cancellation even where restricted IO is unsupported.
            self.check_revocation()?;
            Err(denied())
        }
    }
}

fn denied() -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        "background collection skips protected, linked or non-local source paths",
    )
}

#[cfg(unix)]
fn admitted(home: &Path, path: &Path) -> bool {
    use std::path::Component;
    if !home.is_absolute() || !path.is_absolute() {
        return false;
    }
    let Ok(relative) = path.strip_prefix(home) else { return false };
    if path.components().any(|part| matches!(part, Component::ParentDir | Component::CurDir)) {
        return false;
    }
    let Some(Component::Normal(first)) = relative.components().next() else { return false };
    let name = first.to_string_lossy().to_ascii_lowercase();
    !["desktop", "documents", "downloads", "library", "pictures", "music", "movies", ".trash"]
        .contains(&name.as_str())
}

#[cfg(unix)]
fn restricted_open(home: &Path, path: &Path) -> io::Result<File> {
    use rustix::fs::{Mode, OFlags, open, openat};
    use std::path::Component;
    if !admitted(home, path) {
        return Err(denied());
    }
    let flags = OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK;
    let mut current = open("/", flags | OFlags::DIRECTORY, Mode::empty())?;
    let mut device = None;
    let mut traversed = PathBuf::from("/");
    let mut parts = path
        .components()
        .filter_map(|part| match part {
            Component::Normal(name) => Some(name),
            _ => None,
        })
        .peekable();
    while let Some(name) = parts.next() {
        let flags = if parts.peek().is_some() { flags | OFlags::DIRECTORY } else { flags };
        if let Some(device) = device {
            let next = rustix::fs::statat(&current, name, rustix::fs::AtFlags::SYMLINK_NOFOLLOW)?;
            if next.st_dev != device {
                return Err(denied());
            }
        }
        current = openat(&current, name, flags, Mode::empty()).map_err(|error| {
            if error == rustix::io::Errno::LOOP { denied() } else { io::Error::from(error) }
        })?;
        traversed.push(name);
        let stat = rustix::fs::fstat(&current)?;
        if let Some(device) = device {
            if stat.st_dev != device {
                return Err(denied());
            }
        } else if traversed == home {
            // Darwin's MNT_LOCAL excludes network homes before entering their source trees.
            #[cfg(target_os = "macos")]
            if rustix::fs::fstatfs(&current)?.f_flags & 0x0000_1000 == 0 {
                return Err(denied());
            }
            device = Some(stat.st_dev);
        }
    }
    let file = File::from(current);
    let metadata = file.metadata()?;
    if !metadata.is_file() && !metadata.is_dir() {
        return Err(denied());
    }
    Ok(file)
}

#[cfg(not(unix))]
fn restricted_open(_home: &Path, _path: &Path) -> io::Result<File> {
    Err(denied())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    #[test]
    fn protected_and_external_paths_are_rejected_without_probing_them() {
        let home = Path::new("/Users/test");
        for suffix in [
            "Desktop/a",
            "documents/a",
            "Downloads/a",
            "Library/Mobile Documents/a",
            ".Trash/a",
            "work/../Documents/a",
        ] {
            assert!(!admitted(home, &home.join(suffix)));
        }
        assert!(!admitted(home, Path::new("/Volumes/data/sessions")));
        assert!(admitted(home, &home.join(".agent/sessions/a.jsonl")));
    }

    #[cfg(unix)]
    #[test]
    fn nested_and_ancestor_links_are_refused_at_open_not_only_discovery() {
        use std::os::unix::fs::symlink;
        let root = tempfile::tempdir().unwrap();
        let home = root.path().canonicalize().unwrap();
        std::fs::create_dir_all(home.join(".agent/sessions")).unwrap();
        std::fs::create_dir_all(home.join("Documents")).unwrap();
        std::fs::write(home.join("Documents/secret.jsonl"), "private").unwrap();
        let files = SourceFiles::background(&home, None, std::sync::Arc::new(|| true));
        let path = home.join(".agent/sessions/file.jsonl");
        std::fs::write(&path, "safe").unwrap();
        assert!(files.open(&path).is_ok());
        std::fs::remove_file(&path).unwrap();
        symlink(home.join("Documents/secret.jsonl"), &path).unwrap();
        assert!(files.open(&path).is_err());
        symlink(home.join("Documents"), home.join("linked")).unwrap();
        assert!(files.open(&home.join("linked/secret.jsonl")).is_err());
        let mut found = crate::Discovery::default();
        assert!(files.entries(&home.join(".agent/sessions"), &mut found).is_empty());
        assert_eq!(found.failures.len(), 1);
    }
    #[test]
    fn foreground_discovery_ignores_dangling_links_but_background_reports_them() {
        let root = tempfile::tempdir().unwrap();
        let home = root.path().canonicalize().unwrap();
        let directory = home.join(".agent");
        std::fs::create_dir(&directory).unwrap();
        std::os::unix::fs::symlink(directory.join("missing"), directory.join("dangling")).unwrap();
        let mut found = crate::Discovery::default();
        let entries = SourceFiles::default().entries(&directory, &mut found);
        assert_eq!(entries.len(), 1);
        assert!(entries[0].metadata.is_symlink());
        assert!(found.failures.is_empty());
        let restricted = SourceFiles::background(&home, None, std::sync::Arc::new(|| true));
        assert!(restricted.entries(&directory, &mut found).is_empty());
        assert_eq!(found.failures.len(), 1);
    }

    #[test]
    fn foreground_can_ignore_unrelated_unreadable_symlinks() {
        let root = tempfile::tempdir().unwrap();
        let home = root.path().canonicalize().unwrap();
        let path = home.join("notes.txt");
        std::os::unix::fs::symlink(&path, &path).unwrap();
        assert!(std::fs::metadata(&path).is_err());
        let mut found = crate::Discovery::default();
        let entries = SourceFiles::default().entries(&home, &mut found);
        assert!(found.failures.is_empty());
        assert_eq!(entries.len(), 1);
        assert!(!entries[0].metadata.is_dir());
        assert!(!entries[0].metadata.is_file());
        assert!(SourceFiles::default().open(&path).is_err());
        let restricted = SourceFiles::background(&home, None, std::sync::Arc::new(|| true));
        assert!(restricted.entries(&home, &mut found).is_empty());
        assert_eq!(found.failures.len(), 1);
    }

    #[test]
    fn relative_reads_resolve_only_for_io_and_keep_restricted_admission() {
        use std::sync::Arc;
        let root = tempfile::tempdir().unwrap();
        let home = root.path().canonicalize().unwrap();
        std::fs::create_dir_all(home.join("work/.agent")).unwrap();
        std::fs::create_dir_all(home.join("Documents/.agent")).unwrap();
        std::fs::write(home.join("work/.agent/session"), "safe").unwrap();
        std::fs::write(home.join("Documents/.agent/session"), "private").unwrap();
        let base = home.join("work");
        let files = SourceFiles::background(&home, Some(&base), Arc::new(|| true));
        let mut found = crate::Discovery::default();
        let entries = files.entries(Path::new(".agent"), &mut found);
        assert!(found.failures.is_empty());
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].path, Path::new(".agent/session"));
        assert!(files.open(&entries[0].path).is_ok());
        assert!(files.metadata(&entries[0].path).unwrap().is_file());
        assert!(files.exists(&entries[0].path).unwrap());
        assert!(files.open(Path::new("../Documents/.agent/session")).is_err());
        std::os::unix::fs::symlink(home.join("Documents"), base.join("linked")).unwrap();
        assert!(files.open(Path::new("linked/.agent/session")).is_err());
        for base in [None, Some(Path::new("relative")), Some(home.join("Documents").as_path())] {
            let files = SourceFiles::background(&home, base, Arc::new(|| true));
            assert!(files.open(Path::new(".agent/session")).is_err());
            assert!(
                files.open(&home.join("work/.agent/session")).is_ok(),
                "absolute sources do not touch an unusable base"
            );
        }
    }

    #[test]
    fn revoked_access_stops_cloned_policy_opens_metadata_and_discovery() {
        use std::sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
        };
        let root = tempfile::tempdir().unwrap();
        let home = root.path().canonicalize().unwrap();
        let path = home.join(".agent");
        std::fs::write(&path, "safe").unwrap();
        let allowed = Arc::new(AtomicBool::new(true));
        let flag = allowed.clone();
        let files = SourceFiles::background(&home, None, Arc::new(move || flag.load(Ordering::Relaxed)));
        assert!(files.open(&path).is_ok());
        let cloned = files.clone();
        allowed.store(false, Ordering::Relaxed);
        assert_eq!(files.open(&path).unwrap_err().kind(), io::ErrorKind::Interrupted);
        assert_eq!(cloned.metadata(&path).unwrap_err().kind(), io::ErrorKind::Interrupted);
        assert_eq!(cloned.exists(&home.join("absent")).unwrap_err().kind(), io::ErrorKind::Interrupted);
        let mut found = crate::Discovery::default();
        assert!(cloned.entries(&path, &mut found).is_empty());
        assert_eq!(found.failures[0].1.kind(), io::ErrorKind::Interrupted);
    }
}
