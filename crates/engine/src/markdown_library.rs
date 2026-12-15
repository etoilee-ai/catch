//! A readable derivative maintained alongside the authoritative archive.
//! The per-profile manifest is private to Catch. Library files are ordinary user documents.
pub mod browser;
pub mod cleanup;
#[cfg(test)]
mod cleanup_tests;
mod generation;
mod guide;
pub(crate) use generation::ensure_default;
pub(crate) use generation::generation;
pub(crate) use guide::check as check_guide;
pub(crate) use guide::safe_skill_path;
mod journal;
mod migration;
mod naming;
#[cfg(test)]
mod naming_tests;
mod publish;
#[cfg(test)]
mod recovery_tests;
mod render;
#[cfg(test)]
mod retrieval;
#[cfg(test)]
mod scale;
#[cfg(test)]
#[cfg(unix)]
mod sync_scale;

use crate::{Edit, EngineError};
use catch_store::StoreError;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::{self, Write},
    path::{Component, Path, PathBuf},
};
use xxhash_rust::xxh3::xxh3_128;

const MANIFEST: &str = "markdown-library.json";
type Result<T> = std::result::Result<T, StoreError>;

#[derive(Serialize, Deserialize, Clone, Default, PartialEq)]
struct Library {
    root: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    guide: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    guide_pending: bool,
    #[serde(default)]
    generation: catch_domain::MarkdownGeneration,
    #[serde(default)]
    entries: BTreeMap<String, Document>,
    #[serde(default)]
    cleanup: Vec<OldFile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pending_move: Option<migration::PendingMove>,
}
#[derive(Serialize, Deserialize, Clone, PartialEq)]
struct Document {
    #[serde(default)]
    inputs: String,
    #[serde(default)]
    title: String,
    /// Base filename before conflict numbering. Absent in pre-migration manifests.
    #[serde(default)]
    suggested: Option<String>,
    project: String,
    relative: PathBuf,
    digest: String,
}
#[derive(Serialize, Deserialize, Clone, PartialEq)]
struct OldFile {
    // Move verification can refer to user edits, which cleanup must never claim as generated.
    annotated: bool,
    root: PathBuf,
    relative: PathBuf,
    digest: String,
}

fn invalid(message: &str) -> io::Error {
    io::Error::other(message)
}
fn hash(bytes: &[u8]) -> String {
    format!("{:032x}", xxh3_128(bytes))
}
fn stream_hash(input: impl io::Read) -> io::Result<String> {
    copy_and_hash(input, io::sink())
}

fn copy_and_hash(mut input: impl io::Read, mut output: impl Write) -> io::Result<String> {
    let mut hasher = xxhash_rust::xxh3::Xxh3::new();
    let mut buffer = [0; 16 * 1024];
    loop {
        match input.read(&mut buffer) {
            Ok(0) => return Ok(format!("{:032x}", hasher.digest128())),
            Ok(n) => {
                output.write_all(&buffer[..n])?;
                hasher.update(&buffer[..n]);
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
}

fn file_hash(path: &Path) -> io::Result<String> {
    stream_hash(fs::File::open(path)?)
}
fn key(agent: &str, session: &str) -> String {
    hash(format!("{agent}\0{session}").as_bytes())
}

fn load(data: &Path) -> Result<Option<Library>> {
    match fs::read(data.join(MANIFEST)) {
        Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes).map_err(io::Error::other)?)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn atomic(path: &Path, bytes: &[u8], replace: bool) -> io::Result<()> {
    atomic_write(path, replace, |out| out.write_all(bytes))
}

fn atomic_write(
    path: &Path,
    replace: bool,
    write: impl FnOnce(&mut fs::File) -> io::Result<()>,
) -> io::Result<()> {
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or_else(|| invalid("missing parent"))?)?;
    write(tmp.as_file_mut())?;
    tmp.as_file().sync_all()?;
    if replace {
        tmp.persist(path)?;
    } else {
        tmp.persist_noclobber(path)?;
    }
    Ok(())
}

impl Library {
    fn save(&self, data: &Path) -> Result<()> {
        Ok(atomic(&data.join(MANIFEST), &serde_json::to_vec(self).map_err(io::Error::other)?, true)?)
    }
}

// Reject replacement of the library or one of its directories by a link before touching a file.
fn directory(path: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_dir() || fs::canonicalize(path)? != path {
        return Err(invalid("library directory changed"));
    }
    Ok(())
}

fn valid_relative(relative: &Path) -> bool {
    relative.components().count() == 2
        && relative.components().all(|c| matches!(c, Component::Normal(_)))
        && relative.extension().is_some_and(|e| e == "md")
}

fn candidate(root: &Path, relative: &Path, create: bool) -> io::Result<PathBuf> {
    directory(root)?;
    if !valid_relative(relative) {
        return Err(invalid("invalid Markdown path"));
    }
    let path = root.join(relative);
    let parent = path.parent().ok_or_else(|| invalid("missing parent"))?;
    if create {
        match fs::create_dir(parent) {
            Ok(()) => (),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
            Err(e) => return Err(e),
        }
    }
    directory(parent)?;
    Ok(path)
}

fn file(root: &Path, relative: &Path, create: bool) -> io::Result<PathBuf> {
    let path = candidate(root, relative, create)?;
    match fs::symlink_metadata(&path) {
        Ok(m) if !m.is_file() => Err(invalid("a library file was replaced")),
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(path),
    }
}

pub(crate) fn location(data: &Path) -> Result<Option<String>> {
    Ok(load(data)?.map(|lib| lib.root.to_string_lossy().into_owned()))
}

pub fn target(
    data: &Path,
    project: Option<&str>,
    agent: Option<&str>,
    session: Option<&str>,
) -> Result<PathBuf> {
    let lib = load(data)?.ok_or_else(|| invalid("library not enabled"))?;
    directory(&lib.root)?;
    match (project, agent, session) {
        (None, None, None) => Ok(lib.root),
        (Some(id), None, None) => {
            let entry = lib
                .entries
                .values()
                .find(|e| e.project == id)
                .ok_or_else(|| invalid("project unavailable"))?;
            let path = file(&lib.root, &entry.relative, false)?;
            Ok(path.parent().expect("validated project directory").to_owned())
        }
        (None, Some(a), Some(s)) => {
            let e = lib.entries.get(&key(a, s)).ok_or_else(|| invalid("conversation unavailable"))?;
            let path = file(&lib.root, &e.relative, false)?;
            if !path.is_file() {
                return Err(invalid("conversation file missing").into());
            }
            Ok(path)
        }
        _ => Err(invalid("invalid scope").into()),
    }
}

pub fn open(data: &Path, project: Option<&str>, agent: Option<&str>, session: Option<&str>) -> Result<()> {
    let path = target(data, project, agent, session)?;
    if agent.is_some() && !crate::open::displayed_by_default_app(&path)? {
        return Err(invalid("file cannot be opened safely").into());
    }
    crate::open::run(&crate::open::launch(&path, crate::open::Action::Open, crate::open::Os::current()))
        .map_err(io::Error::other)?;
    Ok(())
}

impl Library {
    fn retire(&mut self, doc: &Document) {
        self.cleanup.push(OldFile {
            annotated: false,
            root: self.root.clone(),
            relative: doc.relative.clone(),
            digest: doc.digest.clone(),
        });
    }
}

impl Edit<'_> {
    pub fn move_markdown_library(&mut self, parent: &Path) -> std::result::Result<String, EngineError> {
        // Even a failed move can leave a pending publication to reconcile.
        self.engine.markdown_current = false;
        let data = self.engine.store.data_dir();
        let mut lib = load(data)?.ok_or_else(|| StoreError::Io(invalid("library not enabled")))?;
        lib.migrate(data, parent, self.engine.skills.as_ref())?;
        Ok(lib.root.to_string_lossy().into_owned())
    }
}

#[cfg(test)]
mod tests;
