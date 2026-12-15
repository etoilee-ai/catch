//! Folders macOS protects (ADR-0011). Reading in Desktop, Documents, Downloads or iCloud Drive
//! makes the system ask the user the first time, and only the first answer is ever asked for.
//! Catch looks into one only after the user chose to let it in, so the question comes when they
//! expect it: nothing Catch does by itself (a sync, a list, a search) reads in a folder macOS has
//! not been asked about. Once it answered, reading there asks nothing: an allowed folder is read
//! as any other, and a refused one fails at once, so what macOS answers now is read from the
//! folder itself.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use catch_domain::{
    FolderAccess, FolderAccessState, HostEnv, Observation, ObservationStatus, ProtectedFolder,
};
use catch_store::{Reader, StoreError, is_under};

use crate::{Edit, Engine, EngineError, artifact, project};

/// Only macOS protects folders this way; the engine's own tests see what a Mac does everywhere.
const PROTECTS: bool = cfg!(any(target_os = "macos", test));

/// What macOS answered for each protected folder, as Catch last saw it.
#[derive(Debug, Clone, Default)]
pub struct Folders(Vec<(ProtectedFolder, PathBuf, FolderAccessState)>);

impl Folders {
    pub fn read(reader: &Reader, host: &HostEnv) -> Result<Self, StoreError> {
        Self::read_with(reader, host, refuses)
    }

    /// Policy for read projections, created only once a query needs to inspect paths.
    pub(crate) fn read_policy(
        reader: &Reader,
        host: &HostEnv,
    ) -> Result<impl Fn(&Path) -> bool + use<>, StoreError> {
        let folders = Self::read(reader, host)?;
        Ok(move |path: &Path| folders.readable(path))
    }

    /// macOS was asked once the user let Catch into the folder here, which settings record. An
    /// observation proves nothing, not even one of the folder itself: the command line shares this
    /// data and its reads are answered for the terminal, not for Catch. What macOS
    /// answers now is read from the folder itself with `refused`: once it answered, opening the
    /// folder asks nothing, and it is the only sure answer, so a working directory refused for its
    /// own permissions does not refuse the folder, and access turned off or on in System Settings
    /// shows at once.
    pub(crate) fn read_with(
        reader: &Reader,
        host: &HostEnv,
        refused: impl Fn(&Path) -> bool,
    ) -> Result<Self, StoreError> {
        if !PROTECTS {
            return Ok(Self::default());
        }
        let mut folders = Vec::new();
        for folder in ProtectedFolder::ALL {
            let path = folder.path(&host.home);
            let state = if !reader.folder_requested(&path.to_string_lossy())? {
                FolderAccessState::NotRequested
            } else if refused(&path) {
                FolderAccessState::Denied
            } else {
                FolderAccessState::Allowed
            };
            folders.push((folder, path, state));
        }
        Ok(Self(folders))
    }

    /// The worker probes only protected folders it actually reaches; unrelated slow folders
    /// must not block an ordinary project's discovery. Application data has no scan opt-in.
    pub(crate) fn discovery_policy(
        reader: &Reader,
        host: &HostEnv,
    ) -> Result<impl Fn(&Path) -> bool + Send + use<>, StoreError> {
        let folders = Self::read_with(reader, host, |_| false)?;
        let answers = std::cell::RefCell::new(HashMap::new());
        let library = host.home.join("Library").to_string_lossy().into_owned();
        let cloud = ProtectedFolder::IcloudDrive.path(&host.home).to_string_lossy().into_owned();
        Ok(move |path: &Path| {
            let path_text = path.to_string_lossy();
            if PROTECTS
                && is_under(&path_text, &library)
                && !is_under(&path_text, &cloud)
                && !is_under(&cloud, &path_text)
            {
                return false;
            }
            folders.of(path).is_none_or(|(_, folder, state)| {
                *state == FolderAccessState::Allowed
                    && *answers.borrow_mut().entry(folder.clone()).or_insert_with(|| !refuses(folder))
            })
        })
    }

    /// Compared as macOS compares paths, without reading the disk: agents record the spelling they
    /// were given, and `~/desktop/app` is in the Desktop as much as `~/Desktop/app` is.
    fn of(&self, path: &Path) -> Option<&(ProtectedFolder, PathBuf, FolderAccessState)> {
        let path = path.to_string_lossy();
        self.0.iter().find(|(_, folder, _)| is_under(&path, &folder.to_string_lossy()))
    }

    /// Whether Catch reads `path` for what it shows: not in a protected folder macOS has not let
    /// it into. A refused folder is left alone too, as nothing there can be read.
    pub fn readable(&self, path: &Path) -> bool {
        self.of(path).is_none_or(|(_, _, state)| *state == FolderAccessState::Allowed)
    }

    /// Whether a sync may look at the working directory `cwd`: anywhere macOS will not ask about.
    pub(crate) fn observable(&self, cwd: &Path) -> bool {
        self.of(cwd).is_none_or(|(_, _, state)| *state != FolderAccessState::NotRequested)
    }
}

/// Whether the system refuses Catch `dir` now. Asked only of a folder macOS already answered for.
fn refuses(dir: &Path) -> bool {
    matches!(std::fs::read_dir(dir), Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied)
}

/// Whether macOS refuses Catch the protected folder `path` is in. That refusal is the user's answer
/// to macOS, which System Settings changes; a file's own permissions are not.
pub(crate) fn refused_by_macos(path: &Path, home: &Path) -> bool {
    let path = path.to_string_lossy();
    PROTECTS
        && ProtectedFolder::ALL
            .iter()
            .map(|folder| folder.path(home))
            .find(|dir| is_under(&path, &dir.to_string_lossy()))
            .is_some_and(|dir| refuses(&dir))
}

/// The protected folders that hold listed projects or files agents wrote, each with its projects
/// and what macOS answered there: an agent working elsewhere can write to the Desktop, and that
/// file is read only once the user lets Catch in too. Empty on a system that protects no folders.
pub fn folder_access(
    reader: &Reader,
    host: &HostEnv,
    instructions: &[&str],
) -> Result<Vec<FolderAccess>, EngineError> {
    // The UI asks again whenever its window comes back, so nothing is scanned where nothing is kept.
    if !PROTECTS {
        return Ok(Vec::new());
    }
    let folders = Folders::read(reader, host)?;
    let mut projects: HashMap<ProtectedFolder, Vec<String>> = HashMap::new();
    for project in reader.projects()? {
        if let Some((folder, _, _)) = folders.of(Path::new(&project.id)) {
            projects.entry(*folder).or_default().push(project.id);
        }
    }
    for issue in reader.grouping_issues()? {
        if let Some((folder, _, _)) = folders.of(Path::new(&issue.path)) {
            let ids = projects.entry(*folder).or_default();
            let pending = catch_domain::PENDING_PROJECT_ID.to_owned();
            if !ids.contains(&pending) {
                ids.push(pending);
            }
        }
    }
    for file in reader.written_files(None)? {
        let path = Path::new(&file.path);
        if let Some((folder, dir, _)) = folders.of(path)
            && artifact::artifact_kind(path, dir, instructions).is_some()
        {
            projects.entry(*folder).or_default();
        }
    }
    Ok(folders
        .0
        .iter()
        .filter_map(|(folder, _, state)| {
            let project_ids = projects.remove(folder)?;
            Some(FolderAccess { folder: *folder, state: *state, project_ids })
        })
        .collect())
}

impl Edit<'_> {
    /// Reads in `folder` because the user asked Catch to: macOS asks them as the folder is opened,
    /// whatever they answer. Settings record that it asked, which holds even where no conversation
    /// ran. Its working directories are then observed and their conversations grouped again, as
    /// they were grouped by their working directory alone.
    pub fn request_folder_access(&mut self, folder: ProtectedFolder) -> Result<(), EngineError> {
        let dir = folder.path(&self.engine.host.home);
        // Only the question matters here; what macOS answered is read from the folder each time.
        refuses(&dir);
        self.engine.store.request_folder(&dir.to_string_lossy(), crate::now())?;
        let cwds = self.engine.reader().grouping_directories()?;
        let mut seen = HashMap::new();
        self.engine.observe_directories(&mut seen, &cwds)?;
        self.engine.group_projects(&mut seen, catch_store::GroupScope::All)
    }
}

impl Engine {
    /// Records `fresh`, what reading its working directory again found, in place of `stored`, its
    /// last observation if any. Every sync looks again at a directory that is missing, so the same
    /// finding is not written twice: that would make each sync look as if it changed what the app
    /// shows. A working directory in a protected folder was grouped by itself while Catch could not
    /// read there; once it can, what the user decided about that project goes with the
    /// conversations to the project they turn out to be in.
    pub(crate) fn record_observation(
        &mut self,
        fresh: Observation,
        stored: Option<&Observation>,
        markers: &[&str],
    ) -> Result<Observation, EngineError> {
        let mut fresh = match stored {
            Some(old)
                if old.needs_recheck
                    && old.status == ObservationStatus::Resolved
                    && fresh.status != ObservationStatus::Resolved
                    && fresh.issue.as_ref().is_some_and(|issue| {
                        issue.reason != catch_domain::GroupingReason::MissingMetadata
                    }) =>
            {
                let mut retained = old.clone();
                retained.needs_recheck = fresh.issue.as_ref().is_none_or(|issue| {
                    issue.reason != catch_domain::GroupingReason::Missing || issue.path != fresh.cwd
                });
                retained
            }
            _ => fresh,
        };
        project::retain_evidence(&mut fresh, stored);
        self.complete_project_observation(&mut fresh, markers)?;
        if stored == Some(&fresh) {
            return Ok(fresh);
        }
        self.save_project_observation(&fresh, stored, markers)?;
        Ok(fresh)
    }
}

#[cfg(test)]
mod tests;
