//! The optional Skill points at this profile's Markdown library (ADR-0015 §6).
//!
//! Installing it is the one place Catch writes into an agent's configuration directory, so it
//! writes only the folder named after the command in the agent's skills folder, and only while
//! that folder is Catch's: it holds the marker and exactly the entries the marker lists, with the
//! digests it records. Anything else there is the user's, reported and left alone.

use std::collections::{BTreeMap, BTreeSet};
use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use catch_domain::{AgentSkill, AgentSkills, HostEnv, SkillState, SystemText};
use catch_source::{AgentSetup, SourceAdapter};
use serde::{Deserialize, Serialize};
use xxhash_rust::xxh3::xxh3_128;

const TEMPLATE: &str = include_str!("agent_skill/SKILL.md");

/// Lists every other entry Catch wrote into its folder, with its digest.
const MARKER: &str = ".catch-skill.json";

/// The channel name preserves ownership of existing installations across upgrades.
#[derive(Debug, Clone, Copy)]
struct Skill<'a> {
    command: &'a str,
    library: &'a Path,
}

impl Skill<'_> {
    fn entries(&self) -> BTreeMap<&'static str, String> {
        let path = serde_json::to_string(&self.library.to_string_lossy()).expect("serialize library path");
        let text = TEMPLATE.replace("{{command}}", self.command).replace("{{path}}", &path);
        BTreeMap::from([("SKILL.md", text)])
    }
}

/// Availability for installation and copying is independent of the saved path used to
/// identify an existing installation when an external volume is offline.
fn library(data: &Path) -> Result<PathBuf, SkillError> {
    let root = crate::markdown_library::target(data, None, None, None)
        .map_err(|error| at(data)(io::Error::other(error)))?;
    crate::markdown_library::check_guide(&root).map_err(at(&root))?;
    Ok(root)
}

pub fn profile_overview(
    adapters: &[SourceAdapter],
    host: &HostEnv,
    command: &str,
    data: &Path,
) -> Result<AgentSkills, SkillError> {
    let Some(root) =
        crate::markdown_library::location(data).map_err(|error| at(data)(io::Error::other(error)))?
    else {
        return Ok(AgentSkills { command: command.to_owned(), library: None, agents: Vec::new() });
    };
    Ok(overview(adapters, host, Skill { command, library: Path::new(&root) }))
}

impl crate::Edit<'_> {
    /// Resolve and publish inside the same writer turn as other Skill edits and library moves.
    pub fn install_agent_skill(
        &mut self,
        setup: &AgentSetup,
        host: &HostEnv,
        command: &str,
    ) -> Result<(), SkillError> {
        let root = library(self.engine.store.data_dir())?;
        install(setup, host, Skill { command, library: &root })
    }
}

/// Why the Skill could not be installed or removed, or its state read; the UI words each kind.
#[derive(Debug, Serialize, thiserror::Error)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind")]
pub enum SkillError {
    #[serde(rename = "skill_no_config_directory")]
    #[error("{path} does not exist; run the agent once so that it creates it")]
    NoConfigDirectory { path: String },
    /// A folder of the Skill's name that is not Catch's.
    #[serde(rename = "skill_folder_taken")]
    #[error("{path} is not Catch's Skill; move or remove it to install Catch's")]
    FolderTaken { path: String },
    #[serde(rename = "skill_unknown_agent")]
    #[error("Catch reads no agent named {agent}")]
    UnknownAgent { agent: String },
    #[serde(rename = "skill_failed")]
    #[error("{path}: {detail}")]
    Failed { path: String, detail: SystemText },
}

#[derive(Serialize, Deserialize)]
struct Marker {
    entries: BTreeMap<String, String>,
    // The CLI filtered archived and hidden history. Reading the export needs a separate opt-in.
    #[serde(default)]
    markdown: bool,
}

/// What a folder of the command's name holds.
enum Found {
    Absent,
    Foreign,
    /// Catch's, with the digests its marker records.
    Catch(Marker),
}

/// Where the agent reads Catch's Skill: the folder named after the command in its skills folder.
pub fn folder(setup: &AgentSetup, host: &HostEnv, command: &str) -> PathBuf {
    let folder = setup.skills_path(host).join(command);
    catch_source::assert_test_source_path(&folder);
    folder
}

/// The agent whose Skill the user asked for, among those Catch reads.
pub fn setup<'a>(adapters: &'a [SourceAdapter], agent: &str) -> Result<&'a AgentSetup, SkillError> {
    adapters
        .iter()
        .find(|adapter| adapter.id.as_str() == agent)
        .map(|adapter| &adapter.setup)
        .ok_or_else(|| SkillError::UnknownAgent { agent: agent.to_owned() })
}

/// Each agent's folder is read independently so an unreadable one leaves the other rows.
fn overview(adapters: &[SourceAdapter], host: &HostEnv, skill: Skill<'_>) -> AgentSkills {
    let agents = adapters
        .iter()
        .map(|adapter| AgentSkill {
            agent: adapter.id.clone(),
            folder: folder(&adapter.setup, host, skill.command).display().to_string(),
            state: state(&adapter.setup, host, skill),
        })
        .collect();
    let library = crate::markdown_library::check_guide(skill.library)
        .ok()
        .map(|()| skill.library.to_string_lossy().into_owned());
    AgentSkills { command: skill.command.to_owned(), library, agents }
}

/// Kept only by the desktop writer. Startup and recovered moves use the committed path
/// even when the volume is offline. Installation still requires a readable guide.
pub(crate) struct Profile {
    host: HostEnv,
    adapters: std::sync::Arc<[SourceAdapter]>,
    blocked: std::cell::Cell<Option<PathBuf>>,
}

impl Profile {
    pub(crate) fn open(host: HostEnv, adapters: std::sync::Arc<[SourceAdapter]>, data: &Path) -> Self {
        let profile = Self { host, adapters, blocked: std::cell::Cell::new(None) };
        if let Ok(Some(root)) = crate::markdown_library::location(data) {
            profile.follow(Path::new(&root));
        }
        profile
    }

    pub(crate) fn follow(&self, root: &Path) -> bool {
        if !crate::markdown_library::safe_skill_path(root) {
            self.blocked.set(Some(root.to_owned()));
            return false;
        }
        self.blocked.set(None);
        let command = catch_domain::BuildChannel::current().command();
        refresh(&self.adapters, &self.host, Skill { command, library: root });
        true
    }

    /// A paused export can have a blocked Skill and no pending guide publication.
    pub(crate) fn retry_if_blocked(&self) -> bool {
        self.blocked.take().is_some_and(|root| self.follow(&root))
    }
}

/// Update only previously installed, unedited copies.
fn refresh(adapters: &[SourceAdapter], host: &HostEnv, skill: Skill<'_>) {
    for adapter in adapters {
        let folder = folder(&adapter.setup, host, skill.command);
        let entries = skill.entries();
        let replaced = match inspect(&folder) {
            Ok(Found::Catch(marker)) if marker.markdown && marker.entries != digests(&entries) => {
                write(&folder, &entries)
            }
            Err(error) => Err(SkillError::from(error)),
            _ => Ok(()),
        };
        // Settings show the copy as it is, with the action that fits it.
        if let Err(error) = replaced {
            tracing::warn!(agent = adapter.id.as_str(), %error, "Catch's Skill could not be replaced");
        }
    }
}

fn state(setup: &AgentSetup, host: &HostEnv, skill: Skill<'_>) -> SkillState {
    match inspect(&folder(setup, host, skill.command)) {
        Err(Unread { path, detail }) => SkillState::Unreadable { path, detail },
        Ok(Found::Absent) if !setup.config_path(host).is_dir() => SkillState::NoConfigDirectory,
        Ok(Found::Absent) => SkillState::Absent,
        Ok(Found::Foreign) => SkillState::Foreign,
        Ok(Found::Catch(recorded)) if recorded.markdown && recorded.entries == digests(&skill.entries()) => {
            SkillState::Installed
        }
        Ok(Found::Catch(_)) => SkillState::Outdated,
    }
}

/// Writes the Skill for the agent, or replaces Catch's copy that differs. The skills folder is
/// created only inside the agent's existing configuration directory, so installing never makes
/// it look as though an agent the user lacks were set up.
fn install(setup: &AgentSetup, host: &HostEnv, skill: Skill<'_>) -> Result<(), SkillError> {
    let folder = folder(setup, host, skill.command);
    let entries = skill.entries();
    match inspect(&folder)? {
        Found::Foreign => Err(taken(&folder)),
        Found::Catch(recorded) if recorded.markdown && recorded.entries == digests(&entries) => Ok(()),
        Found::Catch(_) => write(&folder, &entries),
        Found::Absent => {
            let skills = setup.skills_path(host);
            match fs::create_dir(&skills) {
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    let path = setup.config_path(host).display().to_string();
                    return Err(SkillError::NoConfigDirectory { path });
                }
                Err(error) if error.kind() != io::ErrorKind::AlreadyExists => return Err(at(&skills)(error)),
                _ => {}
            }
            match fs::create_dir(&folder) {
                // Made by someone else since it was found absent.
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Err(taken(&folder)),
                Err(error) => Err(at(&folder)(error)),
                Ok(()) => write(&folder, &entries).inspect_err(|_| undo(&folder, &entries)),
            }
        }
    }
}

/// Deletes Catch's folder, entry by entry, and leaves anything that is not Catch's.
pub fn remove(setup: &AgentSetup, host: &HostEnv, command: &str) -> Result<(), SkillError> {
    let folder = folder(setup, host, command);
    match inspect(&folder)? {
        Found::Absent => Ok(()),
        Found::Foreign => Err(taken(&folder)),
        Found::Catch(recorded) => {
            for name in recorded.entries.keys().map(String::as_str).chain([MARKER]) {
                let path = folder.join(name);
                fs::remove_file(&path).map_err(at(&path))?;
            }
            // Not `remove_dir_all`: whatever appeared there since it was inspected stays.
            fs::remove_dir(&folder).map_err(at(&folder))
        }
    }
}

fn inspect(folder: &Path) -> Result<Found, Unread> {
    let metadata = match fs::symlink_metadata(folder) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Found::Absent),
        metadata => metadata.map_err(unread(folder))?,
    };
    // Catch makes a real directory, never a link to one.
    if !metadata.is_dir() {
        return Ok(Found::Foreign);
    }
    let marker = folder.join(MARKER);
    let marker = match fs::read(&marker) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Found::Foreign),
        bytes => bytes.map_err(unread(&marker))?,
    };
    let Ok(marker) = serde_json::from_slice::<Marker>(&marker) else { return Ok(Found::Foreign) };
    let entries = &marker.entries;
    let mut names = BTreeSet::new();
    for entry in fs::read_dir(folder).map_err(unread(folder))? {
        names.insert(entry.map_err(unread(folder))?.file_name());
    }
    // Directory listings hold single names only, so an exact match also keeps a marker from
    // naming anything outside the folder for removal.
    let listed = entries.keys().map(OsString::from).chain([OsString::from(MARKER)]).collect::<BTreeSet<_>>();
    if names != listed {
        return Ok(Found::Foreign);
    }
    for (name, digest) in entries {
        let path = folder.join(name);
        if !fs::symlink_metadata(&path).map_err(unread(&path))?.is_file()
            || digest_of(&fs::read(&path).map_err(unread(&path))?) != *digest
        {
            return Ok(Found::Foreign);
        }
    }
    Ok(Found::Catch(marker))
}

/// Writes each entry, then the marker that makes them Catch's. Each file is replaced whole, so an
/// agent never reads half of one. An interruption between the two leaves entries the marker does
/// not record: the folder then counts as the user's, which keeps Catch from overwriting it.
fn write(folder: &Path, entries: &BTreeMap<&'static str, String>) -> Result<(), SkillError> {
    for (name, text) in entries {
        replace(&folder.join(name), text.as_bytes())?;
    }
    let marker = Marker { entries: digests(entries), markdown: true };
    let marker = serde_json::to_vec_pretty(&marker).expect("a map of strings serializes");
    replace(&folder.join(MARKER), &marker)
}

/// Takes back what an install that failed wrote into the folder it made, and the folder unless
/// something else appeared there meanwhile, which is not Catch's to delete.
fn undo(folder: &Path, entries: &BTreeMap<&'static str, String>) {
    for name in entries.keys().copied().chain([MARKER]) {
        drop(fs::remove_file(folder.join(name)));
    }
    drop(fs::remove_dir(folder));
}

fn replace(path: &Path, bytes: &[u8]) -> Result<(), SkillError> {
    let mut name = path.file_name().expect("entries are file names").to_owned();
    name.push(".new");
    let new = path.with_file_name(name);
    fs::write(&new, bytes)
        .and_then(|()| fs::rename(&new, path))
        .inspect_err(|_| drop(fs::remove_file(&new)))
        .map_err(at(path))
}

fn digests(entries: &BTreeMap<&'static str, String>) -> BTreeMap<String, String> {
    entries.iter().map(|(name, text)| ((*name).to_owned(), digest_of(text.as_bytes()))).collect()
}

fn digest_of(bytes: &[u8]) -> String {
    format!("xxh3-128:{:032x}", xxh3_128(bytes))
}

fn taken(folder: &Path) -> SkillError {
    SkillError::FolderTaken { path: folder.display().to_string() }
}

fn at(path: &Path) -> impl Fn(io::Error) -> SkillError + '_ {
    move |error| SkillError::Failed { path: path.display().to_string(), detail: SystemText::of(&error) }
}

/// `path` could not be read while telling whose the folder is.
struct Unread {
    path: String,
    detail: SystemText,
}

impl From<Unread> for SkillError {
    fn from(Unread { path, detail }: Unread) -> Self {
        SkillError::Failed { path, detail }
    }
}

fn unread(path: &Path) -> impl Fn(io::Error) -> Unread + '_ {
    move |error| Unread { path: path.display().to_string(), detail: SystemText::of(&error) }
}

#[cfg(test)]
mod tests;
