use super::{Document, Library, Result, directory, file, hash, journal::Journal, key, load, naming, render};
use crate::{Edit, Engine, EngineError, agent_skill::Profile};
use catch_domain::MarkdownGeneration as Generation;
use catch_store::MarkdownSession;
use std::{
    collections::BTreeSet,
    fs, io,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

/// Called while holding the writer lock. Keep an existing manifest (including a pause)
/// and never adopt an unrelated directory that happens to have the default name.
pub(crate) fn ensure_default(data: &Path) -> Result<()> {
    let mut lib = load_or_create(data)?;
    if lib.pending_move.is_some() {
        lib.finish_cleanup(data, None)?;
    }
    Ok(())
}

fn load_or_create(data: &Path) -> Result<Library> {
    if let Some(lib) = load(data)? {
        return Ok(lib);
    }
    let profile = fs::canonicalize(data)?;
    for suffix in 1usize.. {
        let name = if suffix == 1 { "Catch Sessions".into() } else { format!("Catch Sessions ({suffix})") };
        let root = profile.join(name);
        match fs::create_dir(&root) {
            Ok(()) => {
                let lib = Library { root, ..Default::default() };
                if let Err(error) = lib.save(data) {
                    let _ = fs::remove_dir(&lib.root);
                    return Err(error);
                }
                return Ok(lib);
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
            Err(e) => return Err(e.into()),
        }
    }
    unreachable!()
}

pub fn generation(data: &Path) -> Result<Generation> {
    Ok(load(data)?.map_or(Generation::Failed, |lib| lib.generation))
}

impl Edit<'_> {
    pub fn set_markdown_generation(&mut self, enabled: bool) -> std::result::Result<(), EngineError> {
        let data = self.engine.store.data_dir();
        let mut lib = load_or_create(data)?;
        lib.generation = if enabled { Generation::Preparing } else { Generation::Paused };
        lib.save(data)?;
        self.engine.markdown_current = false;
        Ok(())
    }
}

impl Engine {
    /// Give queued edits and shutdown a turn between documents. A read failure is retried
    /// on the next normal sync, independently of the authoritative archive's health.
    pub(crate) fn refresh_markdown(
        &mut self,
        changed: bool,
        waiting: impl FnMut() -> bool,
        mut notify: impl FnMut(),
    ) -> bool {
        let mut published = false;
        let finished = if self.markdown_current && !changed {
            if let Some(root) = &self.pending_guide {
                match super::guide::retry(self.store.data_dir(), root) {
                    Ok(true) => {
                        self.pending_guide = None;
                        published = true;
                    }
                    Ok(false) => (),
                    Err(error) => tracing::warn!(%error, "Markdown guide retry failed"),
                }
            }
            true
        } else {
            match self.reconcile_markdown_until(waiting, &mut notify) {
                Ok(result) => {
                    self.markdown_current = result.is_some();
                    self.pending_guide = result.and_then(|(_, pending)| pending);
                    self.markdown_current
                }
                Err(error) => {
                    self.markdown_current = false;
                    tracing::warn!(%error, "Markdown library update failed");
                    true
                }
            }
        };
        // A recovered move supersedes the blocked path. Even a failed export can leave
        // a safe, offline root for an already installed Skill.
        if self.skills.as_ref().is_some_and(Profile::retry_if_blocked) || published {
            notify();
        }
        finished
    }
    #[cfg(test)]
    pub(super) fn reconcile_markdown(&self) -> Result<usize> {
        Ok(self.reconcile_markdown_until(|| false, || {})?.unwrap_or_default().0)
    }
    pub(super) fn reconcile_markdown_until(
        &self,
        mut waiting: impl FnMut() -> bool,
        mut notify: impl FnMut(),
    ) -> Result<Option<(usize, Option<PathBuf>)>> {
        let data = self.store.data_dir();
        let Some(mut lib) = load(data)? else { return Ok(Some((0, None))) };
        // The first sync populates the project chooser before the user can decline exports.
        if !self.reader().first_run_done()? {
            return Ok(Some((0, None)));
        }
        let result = self.update_library(&mut lib, &mut waiting, &mut notify);
        if result.is_err() && lib.generation != Generation::Paused {
            lib.generation = Generation::Failed;
            lib.save(data)?;
            notify();
        }
        Ok(result?.map(|rendered| (rendered, lib.guide_pending.then_some(lib.root))))
    }
    fn update_library(
        &self,
        lib: &mut Library,
        waiting: &mut impl FnMut() -> bool,
        notify: &mut impl FnMut(),
    ) -> Result<Option<usize>> {
        let data = self.store.data_dir();
        lib.finish_cleanup(data, self.skills.as_ref())?;
        let mut journal = Journal::new(data);
        directory(&lib.root)?;
        let original = lib.clone();
        let paused = lib.generation == Generation::Paused;
        let published_guide = (!paused || lib.guide_pending) && lib.ensure_guide();
        let sessions = self.reader().markdown_sessions()?;
        let reserved =
            original.entries.values().map(|doc| super::publish::reservation(&doc.relative)).collect();
        let total = sessions.len();
        let mut seen = BTreeSet::new();
        let mut rendered = 0;
        let mut checkpoint = Instant::now();
        for (index, session) in sessions.iter().enumerate() {
            if waiting() {
                if published_guide || rendered > 0 || *lib != original {
                    journal.checkpoint(lib)?;
                    notify();
                }
                return Ok(None);
            }
            let id = key(session.agent.as_str(), &session.session_id);
            if !paused && self.update_library_document(lib, &mut journal, session, &id, &reserved)? {
                rendered += 1;
                if rendered == 1 || checkpoint.elapsed() >= Duration::from_secs(2) {
                    lib.generation = Generation::Generating {
                        checked: u32::try_from(index + 1).unwrap_or(u32::MAX),
                        total: u32::try_from(total).unwrap_or(u32::MAX),
                    };
                    journal.checkpoint(lib)?;
                    notify();
                    checkpoint = Instant::now();
                }
            }
            seen.insert(id);
        }
        for (id, old) in &original.entries {
            if !seen.contains(id) {
                lib.retire(old);
                lib.entries.remove(id);
            }
        }
        if !paused {
            lib.generation = Generation::Current;
        }
        // Restoring a missing file can leave the original entry unchanged while
        // the on-disk manifest still reports an intermediate progress checkpoint.
        if published_guide || rendered > 0 || *lib != original {
            journal.checkpoint(lib)?;
            notify();
        }
        lib.finish_cleanup(data, self.skills.as_ref())?;
        Ok(Some(rendered))
    }

    fn update_library_document(
        &self,
        lib: &mut Library,
        journal: &mut Journal<'_>,
        session: &MarkdownSession,
        id: &str,
        reserved: &BTreeSet<String>,
    ) -> Result<bool> {
        let name = match session.project_id.as_str() {
            "" => "Unclassified",
            catch_domain::PENDING_PROJECT_ID => "Pending",
            id => session
                .project_name
                .as_deref()
                .unwrap_or_else(|| Path::new(id).file_name().and_then(|n| n.to_str()).unwrap_or("Project")),
        };
        let name = catch_redact::redact(name).text;
        let parser =
            self.adapters.iter().find(|a| a.id.as_str() == session.agent).map(|a| a.parser.parse_version());
        // Bump the format version when rendering or redaction changes. Older manifests have
        // an empty fingerprint and regenerate once.
        let inputs = hash(
            &serde_json::to_vec(&(
                4,
                parser,
                &session.progress,
                &session.project_id,
                &name,
                &session.source_title,
                &session.first_prompt,
                session.started_at,
            ))
            .map_err(io::Error::other)?,
        );
        if let Some(doc) = lib.entries.get(id)
            && doc.inputs == inputs
        {
            match file(&lib.root, &doc.relative, false) {
                Ok(path) if path.try_exists()? => return Ok(false),
                Err(err) if err.kind() != io::ErrorKind::NotFound => return Err(err.into()),
                _ => (),
            }
        }
        let document = naming::name(session);
        let body = render::conversation(self.reader(), session, &name, &document.title)?;
        let folder = format!("{} - {}", render::slug(&name), &hash(session.project_id.as_bytes())[..12]);
        let relative = PathBuf::from(folder).join(document.filename);
        let doc = Document {
            project: session.project_id.clone(),
            relative,
            digest: hash(body.as_bytes()),
            inputs,
            title: document.title,
            suggested: None,
        };
        lib.publish_document(journal, id, doc, body.as_bytes(), reserved)?;
        Ok(true)
    }
}
