use super::{Library, OldFile, Result, atomic_write, directory, file, invalid};
use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

/// Before rename, the private staging directory owns incomplete copies. After rename the final
/// directory owns the verified copies. The original remains authoritative until the manifest switches.
#[derive(Serialize, Deserialize, Clone, PartialEq)]
pub(super) struct PendingMove {
    pub(super) stage: PathBuf,
    destination: PathBuf,
    files: Vec<OldFile>,
}

fn remove_matching(root: &Path, doc: &OldFile) -> io::Result<()> {
    let path = match file(root, &doc.relative, false) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return directory(root),
        result => result?,
    };
    match super::file_hash(&path) {
        Ok(digest) if digest == doc.digest => {
            #[cfg(test)]
            super::recovery_tests::fault("cleanup")?;
            fs::remove_file(&path)?;
            let _ = fs::remove_dir(path.parent().expect("validated project directory"));
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => return directory(root),
        Err(e) => return Err(e),
        _ => (),
    }
    Ok(())
}

impl Library {
    pub(super) fn finish_cleanup(
        &mut self,
        data: &Path,
        skills: Option<&crate::agent_skill::Profile>,
    ) -> Result<()> {
        super::journal::recover(self, data)?;
        if let Some(pending) = self.pending_move.clone() {
            if pending.stage.try_exists()? {
                for doc in &pending.files {
                    remove_matching(&pending.stage, doc)?;
                }
                // Clear the intent before removing the stage: its absence signals publication.
                self.pending_move = None;
                self.save(data)?;
                let _ = fs::remove_dir(&pending.stage);
            } else {
                directory(&pending.destination)?;
                let mut next = Self { root: pending.destination.clone(), ..Default::default() };
                // A user-supplied guide can support an installed Skill without belonging to us.
                if self.generation != catch_domain::MarkdownGeneration::Paused
                    || self.guide_pending
                    || self.guide.is_some()
                    || super::guide::check(&self.root).is_ok()
                {
                    next.ensure_guide();
                }
                self.cleanup.extend(pending.verified_originals()?);
                let old = std::mem::replace(&mut self.root, next.root);
                let guide = std::mem::replace(&mut self.guide, next.guide);
                self.guide_pending = next.guide_pending;
                self.pending_move = None;
                self.save(data)?;
                // Follow the new root before removing any original, even if cleanup will fail.
                if let Some(skills) = skills {
                    skills.follow(&self.root);
                }
                if self.guide.is_some() {
                    super::guide::retire(&old, guide.as_deref());
                }
            }
        }
        if !self.cleanup.is_empty() {
            for old in &self.cleanup {
                // A sync client can replace the destination even after successful verification.
                if !old.annotated {
                    remove_matching(&old.root, old)?;
                }
            }
            self.cleanup.clear();
            self.save(data)?;
        }
        Ok(())
    }

    pub(super) fn prepare_move(&mut self, data: &Path, destination: PathBuf) -> Result<PendingMove> {
        let mut files = Vec::with_capacity(self.entries.len());
        for doc in self.entries.values() {
            let digest = super::file_hash(&file(&self.root, &doc.relative, false)?)?;
            files.push(OldFile {
                annotated: digest != doc.digest,
                root: self.root.clone(),
                relative: doc.relative.clone(),
                digest,
            });
        }
        let stage = tempfile::Builder::new()
            .prefix(".catch-move-")
            .tempdir_in(destination.parent().expect("destination has a parent"))?;
        let pending = PendingMove { stage: stage.path().to_owned(), destination, files };
        self.pending_move = Some(pending.clone());
        self.save(data)?;
        let _ = stage.keep();
        Ok(pending)
    }

    pub(super) fn migrate(
        &mut self,
        data: &Path,
        parent: &Path,
        skills: Option<&crate::agent_skill::Profile>,
    ) -> Result<()> {
        self.finish_cleanup(data, skills)?;
        directory(&self.root)?;
        let parent = fs::canonicalize(parent)?;
        let next = parent.join("Catch Sessions");
        if self.root == next {
            return Ok(());
        }
        let profile = fs::canonicalize(data)?;
        if parent.starts_with(&self.root)
            || self.root.starts_with(&next)
            || next.starts_with(&profile)
            || profile.starts_with(&next)
        {
            return Err(invalid("choose a folder outside the library and Catch data").into());
        }
        if next.try_exists()? {
            directory(&next)?;
            if fs::read_dir(&next)?.next().is_some() {
                return Err(invalid("the destination already contains files").into());
            }
        }
        let pending = self.prepare_move(data, next)?;
        pending.publish()?;
        self.finish_cleanup(data, skills)
    }
}

impl PendingMove {
    fn verified_originals(&self) -> Result<Vec<OldFile>> {
        let mut verified = Vec::new();
        for doc in &self.files {
            // Preserve the original if someone changed the copy since publication.
            match file(&self.destination, &doc.relative, false).and_then(|path| super::file_hash(&path)) {
                Ok(digest) if !doc.annotated && digest == doc.digest => verified.push(doc.clone()),
                Err(e) if e.kind() == io::ErrorKind::NotFound => directory(&self.destination)?,
                Err(e) => return Err(e.into()),
                _ => (),
            }
        }
        directory(&self.destination)?;
        Ok(verified)
    }

    fn publish(&self) -> Result<()> {
        for doc in &self.files {
            let source = fs::File::open(file(&doc.root, &doc.relative, false)?)?;
            let dest = file(&self.stage, &doc.relative, true)?;
            stage_copy(source, &dest, &doc.digest)?;
            if super::file_hash(&dest)? != doc.digest {
                return Err(invalid("copy verification failed").into());
            }
        }
        // Windows cannot rename onto an empty directory. remove_dir refuses a nonempty one.
        match fs::remove_dir(&self.destination) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            result => result?,
        }
        #[cfg(test)]
        super::recovery_tests::fault("move")?;
        fs::rename(&self.stage, &self.destination)?;
        Ok(())
    }
}

#[test]
fn a_paused_move_retries_a_blocked_guide_after_restart() {
    use crate::test_support::{dir, engine};
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let data = home.join("data");
    let mut app = engine(&data, &home);
    app.store.finish_first_run(1).unwrap();
    let mut lib = Library {
        root: dir(&home, "old"),
        generation: catch_domain::MarkdownGeneration::Paused,
        ..Default::default()
    };
    fs::write(lib.root.join("AGENTS.md"), "my guide").unwrap();
    let next = home.join("new");
    lib.prepare_move(&data, next.clone()).unwrap().publish().unwrap();
    let guide = next.join("AGENTS.md");
    fs::create_dir(&guide).unwrap();
    super::ensure_default(&data).unwrap();
    assert_eq!(super::load(&data).unwrap().unwrap().root, next);
    drop(app);
    let mut restarted = engine(&data, &home);
    restarted.sync().unwrap();
    fs::remove_dir(&guide).unwrap();
    assert!(!restarted.sync().unwrap().changed);
    assert!(guide.is_file());
    assert_eq!(super::generation(&data).unwrap(), catch_domain::MarkdownGeneration::Paused);
}

#[test]
fn verification_distinguishes_a_missing_copy_from_an_offline_destination() {
    let dir = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(dir.path()).unwrap();
    let pending = PendingMove {
        stage: home.join("stage"),
        destination: home.join("destination"),
        files: vec![OldFile {
            annotated: false,
            root: home.join("old"),
            relative: PathBuf::from("project/test.md"),
            digest: super::hash(b"saved"),
        }],
    };
    fs::create_dir(&pending.destination).unwrap();
    assert!(pending.verified_originals().unwrap().is_empty());
    fs::remove_dir(&pending.destination).unwrap();
    assert!(pending.verified_originals().is_err());
}

#[test]
fn cleanup_after_a_move_never_retires_the_only_copy_of_an_annotation() {
    use crate::test_support::{dir, engine};
    use catch_domain::DataPreview;
    for explicit in [true, false] {
        let temp = tempfile::tempdir().unwrap();
        let home = fs::canonicalize(temp.path()).unwrap();
        let data = home.join("data");
        let mut app = engine(&data, &home);
        let mut lib = Library { root: dir(&home, "old"), ..Default::default() };
        let relative = PathBuf::from("project/a.md");
        lib.publish("a", "project", relative.clone(), b"generated").unwrap();
        let path = lib.root.join(&relative);
        fs::write(&path, b"my note").unwrap();
        let next = home.join("new");
        let pending = lib.prepare_move(&data, next.clone()).unwrap();
        pending.publish().unwrap();
        assert!(pending.verified_originals().unwrap().is_empty());
        // Even a journal containing an annotated original must keep it.
        lib.cleanup = pending.files.clone();
        lib.pending_move = None;
        lib.root = next.clone();
        lib.save(&data).unwrap();
        fs::remove_file(next.join(relative)).unwrap();
        if explicit {
            let plan = super::cleanup::inspect(app.reader(), &data, DataPreview::Markdown, None).unwrap();
            assert_eq!((plan.files, plan.unchanged), (1, 0));
            app.edit(|e| e.clean_data(false, &plan.confirmation.unwrap())).unwrap();
        } else {
            lib.finish_cleanup(&data, None).unwrap();
        }
        assert_eq!(fs::read(path).unwrap(), b"my note");
    }
}

fn stage_copy(source: impl io::Read, dest: &Path, digest: &str) -> io::Result<()> {
    atomic_write(dest, false, |out| {
        if super::copy_and_hash(source, out)? != digest {
            return Err(invalid("source changed during migration"));
        }
        Ok(())
    })
}

#[test]
fn staging_streams_the_source_and_rejects_changed_content_before_publication() {
    struct Source<'a>(&'a [u8]);
    impl io::Read for Source<'_> {
        fn read_to_end(&mut self, _: &mut Vec<u8>) -> io::Result<usize> {
            panic!("migration must not buffer the entire file");
        }
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            self.0.read(buf)
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("copy.md");
    let data = vec![42; 65537];
    let digest = super::hash(&data);
    assert!(stage_copy(Source(b"changed"), &dest, &digest).is_err());
    assert!(!dest.exists());
    stage_copy(Source(&data), &dest, &digest).unwrap();
    assert_eq!(fs::read(dest).unwrap(), data);
}
