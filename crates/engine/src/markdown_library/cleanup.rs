//! Profile-owned data only. Revalidate the displayed scope with the writer before retiring files.
use super::{Edit, EngineError, Path, Result, directory, file, fs, hash, invalid, io, key, load};
use catch_domain::{DataFolder, DataPreview, LocalData, MarkdownGeneration};
use catch_store::Reader;
use std::collections::BTreeSet;
use std::fmt::Write;

fn document_size(root: &Path, relative: &Path) -> io::Result<Option<(std::path::PathBuf, u64)>> {
    let read = || {
        let path = file(root, relative, false)?;
        let meta = fs::symlink_metadata(&path)?;
        if !meta.is_file() {
            return Err(invalid("library file replaced"));
        }
        Ok((path, meta.len()))
    };
    match read() {
        Ok(info) => Ok(Some(info)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            directory(root)?;
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

pub(crate) fn inspect(
    reader: &Reader,
    data: &Path,
    scope: DataPreview,
    dir: Option<&str>,
) -> Result<LocalData> {
    let storage = reader.storage(data)?;
    let mut info = LocalData {
        root: data.to_string_lossy().into_owned(),
        projects: storage.projects,
        sessions: storage.sessions,
        archive_bytes: storage.archive,
        index_bytes: storage.index,
        backups: storage.backups,
        backup_bytes: storage.copies,
        damaged: storage.damaged,
        paused: reader.collection_paused()?,
        ..Default::default()
    };
    let selected = dir
        .map(|path| reader.sessions_for_exclusion(&catch_store::dir_key(path)))
        .transpose()?
        .map(|rows| rows.into_iter().map(|(a, s)| key(&a, &s)).collect::<BTreeSet<_>>());
    if let Some(path) = dir {
        info.sessions =
            u32::try_from(reader.conversations_under(&catch_store::dir_key(path))?).unwrap_or(u32::MAX);
    }
    let preview = !matches!(scope, DataPreview::Storage);
    let mut revision = format!("{scope:?} {dir:?}");
    if matches!(scope, DataPreview::All) {
        revision.push_str(&reader.cleanup_revision()?);
        revision.push_str(&format!("{:?}", (info.sessions, info.backups, info.backup_bytes, info.damaged)));
    }
    if let Some(lib) = load(data)? {
        info.library = Some(lib.root.to_string_lossy().into_owned());
        if preview && (lib.pending_move.is_some() || data.join(super::journal::JOURNAL).try_exists()?) {
            return Err(invalid("finish updating the library first").into());
        }
        let entries = lib
            .entries
            .iter()
            .filter(|(id, _)| selected.as_ref().is_none_or(|ids| ids.contains(*id)))
            .map(|(id, doc)| (id.as_str(), &lib.root, &doc.relative, &doc.digest, false));
        let pending = lib
            .cleanup
            .iter()
            .filter(|_| selected.is_none())
            .map(|doc| ("pending", &doc.root, &doc.relative, &doc.digest, doc.annotated));
        let mut previous = BTreeSet::new();
        let mut unavailable = BTreeSet::new();
        for (id, root, relative, digest, annotated) in entries.chain(pending) {
            let (path, size) = match document_size(root, relative) {
                Ok(Some(meta)) => meta,
                Ok(None) => continue,
                Err(_) if !preview => {
                    unavailable.insert(root.to_string_lossy().into_owned());
                    continue;
                }
                Err(e) => return Err(e.into()),
            };
            info.files += 1;
            info.markdown_bytes += size;
            if preview && !annotated && super::file_hash(&path)? == *digest {
                if root != &lib.root {
                    previous.insert(root.to_string_lossy().into_owned());
                }
                info.unchanged += 1;
                info.unchanged_bytes += size;
                let _ = writeln!(revision, "{id} {path:?} {digest}");
            }
        }
        info.previous_libraries = previous.into_iter().collect();
        info.unavailable_libraries = unavailable.into_iter().collect();
    }
    if preview {
        info.confirmation = Some(hash(revision.as_bytes()));
    }
    Ok(info)
}

impl Edit<'_> {
    pub fn clean_data(&mut self, all: bool, confirmation: &str) -> std::result::Result<(), EngineError> {
        let data = self.engine.store.data_dir().to_owned();
        let scope = if all { DataPreview::All } else { DataPreview::Markdown };
        let plan = inspect(self.engine.reader(), &data, scope, None)?;
        if plan.confirmation.as_deref() != Some(confirmation) {
            return Err(catch_store::StoreError::Io(invalid("cleanup scope changed")).into());
        }
        if all {
            self.engine.forget_derived_state();
            self.engine.remote_tried.clear();
            self.engine.remote_roots = None;
            self.engine.document_discovery = Default::default();
            self.engine.runs = Default::default();
            self.engine.store.clear_conversations()?;
        }
        self.engine.markdown_current = false;
        clear_library(&data, all, self.engine.skills.as_ref())?;
        if all && !self.engine.store.finish_purge()? {
            return Err(
                catch_store::StoreError::Io(invalid("database log cleanup is waiting for readers")).into()
            );
        }
        Ok(())
    }

    pub fn resume_collection(&mut self) -> std::result::Result<(), EngineError> {
        self.engine.store.set_collection_paused(false)?;
        self.engine.markdown_current = false;
        Ok(())
    }
}

fn clear_library(data: &Path, all: bool, skills: Option<&crate::agent_skill::Profile>) -> Result<()> {
    let Some(mut lib) = load(data)? else { return Ok(()) };
    lib.finish_cleanup(data, skills)?;
    if !all {
        lib.generation = MarkdownGeneration::Paused;
    }
    for doc in std::mem::take(&mut lib.entries).into_values() {
        lib.retire(&doc);
    }
    lib.save(data)?;
    lib.finish_cleanup(data, skills)
}

pub fn open_folder(data: &Path, folder: &DataFolder) -> Result<()> {
    use crate::open::{Action, Os, launch, run};
    let profile = fs::canonicalize(data)?;
    let (path, action) = match folder {
        DataFolder::Profile => (profile, Action::Open),
        DataFolder::Markdown => (super::target(data, None, None, None)?, Action::Open),
        DataFolder::Archive => (profile.join("archive.db"), Action::Reveal),
        DataFolder::Index => (profile.join("index.db"), Action::Reveal),
        DataFolder::Backups => (profile.join("backups"), Action::Open),
        DataFolder::Damaged => (profile.join("damaged"), Action::Open),
    };
    match action {
        Action::Open => directory(&path)?,
        Action::Reveal if !fs::symlink_metadata(&path)?.is_file() => {
            return Err(invalid("database replaced").into());
        }
        Action::Reveal => (),
    }
    run(&launch(&path, action, Os::current())).map_err(io::Error::other)?;
    Ok(())
}
