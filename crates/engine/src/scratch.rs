//! Conversations whose working directory is empty with no project above it, or was a temporary
//! one that is gone (ADR-0001 §7). No read of the directory confirms a project for them now, so
//! they are placed from what the agent recorded: the conversation they were forked from, or the
//! repository they worked in. Without either they are unclassified rather than pending.

use catch_domain::{
    DirLevel, GitEntry, GroupingReason, HostEnv, Observation, ObservationStatus, PENDING_PROJECT_ID,
    ProjectAssignment, ProjectOverrides, RemoteUnread,
};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::Path;

use catch_store::is_under;

use crate::folders::Folders;
use crate::{Engine, EngineError, project};

/// Repositories read for their remote in one sync, and so at most the workers such reads hold.
const REMOTE_READS: usize = 8;
/// Failed reads after which a repository's remote is given up.
const REMOTE_FAILURES: u32 = 3;

/// Environment variables that name the folder for temporary files.
const TEMP_VARS: [&str; 3] = ["TMPDIR", "TEMP", "TMP"];
/// The usual Unix folders for temporary files, with the `/private` spellings macOS resolves to.
const UNIX_TEMP_ROOTS: [&str; 6] =
    ["/tmp", "/var/tmp", "/var/folders", "/private/tmp", "/private/var/tmp", "/private/var/folders"];

/// Whether `path` is in a folder the system keeps for temporary files, where tools and agents
/// create a working directory for one run and delete it afterwards. The folders the environment
/// names count wherever they are (Windows keeps them in the home directory); the usual Unix ones
/// count outside the home directory. Paths compare as the platform's file systems do.
fn in_scratch(path: &str, host: &HostEnv) -> bool {
    let named = TEMP_VARS
        .into_iter()
        .filter_map(|name| host.var(name))
        .any(|root| is_under(path, root) || long_form(root).is_some_and(|root| is_under(path, &root)));
    named
        || (!is_under(path, &host.home.to_string_lossy())
            && UNIX_TEMP_ROOTS.into_iter().any(|root| is_under(path, root)))
}

/// The long form of a Windows path that the environment may name by its short 8.3 form
/// (`C:\Users\JOHNSM~1\…`), while agents record the long one. Each value is resolved once per
/// process, so grouping touches the file system at most once per variable and never per
/// conversation.
#[cfg(windows)]
fn long_form(path: &str) -> Option<String> {
    use std::collections::BTreeMap;
    use std::sync::{Mutex, PoisonError};
    static LONG: Mutex<BTreeMap<String, Option<String>>> = Mutex::new(BTreeMap::new());
    let resolve = || {
        let long = std::fs::canonicalize(path).ok()?;
        let long = long.to_string_lossy();
        let long = match long.strip_prefix(r"\\?\UNC\") {
            Some(share) => format!(r"\\{share}"),
            None => long.strip_prefix(r"\\?\").unwrap_or(long.as_ref()).to_owned(),
        };
        (long != path).then_some(long)
    };
    let mut known = LONG.lock().unwrap_or_else(PoisonError::into_inner);
    known.entry(path.to_owned()).or_insert_with(resolve).clone()
}

#[cfg(not(windows))]
fn long_form(_path: &str) -> Option<String> {
    None
}

/// A working directory that is empty without a project above it, wherever it is, or a temporary
/// one that is gone: the read answered, and what it found is no project. Waiting gives no
/// confirmation, so its conversations are placed from what the agent recorded, or not at all. An
/// empty directory is still read on every sync and is grouped as usual once it holds a project.
pub(crate) fn scratch(observation: &Observation, host: &HostEnv) -> bool {
    gone(observation) && (empty(observation) || in_scratch(&observation.cwd, host))
}

/// Whether a read found the working directory empty, with no Git entry or marker above it.
fn empty(observation: &Observation) -> bool {
    observation.issue.as_ref().is_some_and(|issue| issue.reason == GroupingReason::MissingMetadata)
}

/// Whether a read found the working directory itself gone or left empty with no project above it.
/// A missing parent of a worktree's metadata can come back, so it does not count.
pub(crate) fn gone(observation: &Observation) -> bool {
    observation.status != ObservationStatus::Resolved
        && observation.issue.as_ref().is_some_and(|issue| match issue.reason {
            GroupingReason::Missing => issue.path == observation.cwd,
            GroupingReason::MissingMetadata => true,
            _ => false,
        })
}

/// Reads only the remote of the Git directory `git_dir`, as an observation of it, for a repository
/// that has no working tree of its own (a bare one, or one whose Git directory lies apart).
pub(crate) fn observe_git_dir(git_dir: &Path, readable: &impl Fn(&Path) -> bool) -> Observation {
    let cwd = git_dir.to_string_lossy().into_owned();
    let read = || -> Result<DirLevel, catch_domain::GroupingIssue> {
        project::admitted(git_dir, readable)?;
        let meta = std::fs::metadata(git_dir).map_err(|err| project::read_issue(git_dir, &err))?;
        if !meta.is_dir() {
            return Err(project::issue(git_dir, GroupingReason::Missing));
        }
        let (remote, remote_unread) = match project::config_remote(git_dir.join("config"), readable) {
            Ok(remote) => (remote, None),
            Err(unread) => (None, Some(unread)),
        };
        Ok(DirLevel {
            dir: cwd.clone(),
            git: Some(GitEntry::Repository),
            markers: Vec::new(),
            remote,
            remote_unread,
        })
    };
    match read() {
        Ok(level) => Observation {
            cwd: cwd.clone(),
            status: ObservationStatus::Resolved,
            levels: vec![level],
            issue: None,
            needs_recheck: false,
        },
        Err(issue) => Observation {
            cwd: cwd.clone(),
            status: match issue.reason {
                GroupingReason::AccessRequired | GroupingReason::PermissionDenied => {
                    ObservationStatus::PermissionDenied
                }
                _ => ObservationStatus::Missing,
            },
            levels: Vec::new(),
            issue: Some(issue),
            needs_recheck: false,
        },
    }
}

/// The working tree of the repository whose config holds an observation's remote: a worktree's
/// main repository, or the directory with the `.git` entry. A worktree of a bare repository, or
/// of one whose Git directory lies apart, has no such working tree: it is keyed by that Git
/// directory, whose config is read directly.
fn repository_key(observation: &Observation) -> Option<(String, bool)> {
    let level = observation.levels.iter().find(|level| level.git.is_some())?;
    Some(match &level.git {
        Some(GitEntry::Linked { common_dir: Some(common) }) => {
            let tree = catch_domain::main_repository(common);
            let apart = &tree == common;
            (tree, apart)
        }
        _ => (level.dir.clone(), false),
    })
}

/// A remote URL reduced to its host and path, so the SSH and HTTPS spellings of one repository
/// match: `git@github.com:org/app.git` and `https://GitHub.com/org/app` give `github.com/org/app`.
/// Only the host ignores case, as some servers tell paths apart by case. Local paths and `file://`
/// URLs give none.
pub(crate) fn remote_key(url: &str) -> Option<String> {
    let url = url.trim();
    let (authority, path) = match url.split_once("://") {
        Some((scheme, _)) if scheme.eq_ignore_ascii_case("file") => return None,
        Some((_, rest)) => rest.split_once('/')?,
        // As Git reads it, a single letter before the colon is a Windows drive, not a host.
        None => url.split_once(':').filter(|(authority, path)| {
            authority.len() > 1 && !authority.contains(['/', '\\']) && !path.contains('\\')
        })?,
    };
    let host = authority.rsplit_once('@').map_or(authority, |(_, host)| host);
    let host = host.split(':').next().unwrap_or_default().to_ascii_lowercase();
    let path = path.trim_matches('/');
    // `…/app/.git` names the same repository as `…/app`.
    let path = path.strip_suffix(".git").unwrap_or(path).trim_end_matches('/');
    (!host.is_empty() && !path.is_empty()).then(|| format!("{host}/{path}"))
}

/// The remote key and root of the project an observation confirms, outside temporary folders.
pub(crate) fn observed_remote(
    observation: &Observation,
    host: &HostEnv,
    markers: &[&str],
) -> Option<(String, String)> {
    let ProjectAssignment::Project { root } = project::resolve(observation, host, markers) else {
        return None;
    };
    if in_scratch(&root, host) {
        return None;
    }
    let remote = observation.levels.iter().find(|level| level.git.is_some())?.remote.as_deref()?;
    Some((remote_key(remote)?, root))
}

/// A conversation left pending in an empty directory or a vanished temporary one, by its place
/// in the pass.
pub(crate) struct Stranded {
    pub(crate) index: usize,
    pub(crate) repository_url: Option<String>,
    pub(crate) forked_from: Option<String>,
}

/// The conversations of one pass still to place, by their place in the pass.
struct Placing {
    stranded: HashMap<usize, Stranded>,
    positions: HashMap<(String, String), usize>,
    done: HashSet<usize>,
}

/// Remote keys of the projects confirmed outside temporary folders, each with the roots that have
/// that remote. A remote that roots of more than one project share places nothing.
pub(crate) type RemoteRoots = HashMap<String, BTreeSet<String>>;

/// The `url` of `[remote "origin"]` in a Git config file, read as text without running `git`.
/// Section names ignore case and comments after `#` or `;` are dropped, as Git reads them; values
/// with escapes or continued lines are rare enough in a remote URL to be taken as written.
pub(crate) fn origin_url(config: &Path) -> Result<Option<String>, RemoteUnread> {
    // A path written by an older tool in another encoding must not hide the origin line.
    let text = match std::fs::read(config) {
        Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(RemoteUnread::Failed),
    };
    let mut in_origin = false;
    for line in text.lines().map(str::trim) {
        if let Some(header) = line.strip_prefix('[') {
            let header = header.split(']').next().unwrap_or_default();
            in_origin = header.split_once(char::is_whitespace).is_some_and(|(section, name)| {
                section.eq_ignore_ascii_case("remote") && name.trim() == "\"origin\""
            });
        } else if in_origin
            && let Some((key, value)) = line.split_once('=')
            && key.trim().eq_ignore_ascii_case("url")
        {
            let value = value.trim();
            let value = match value.strip_prefix('"') {
                Some(quoted) => quoted.split('"').next().unwrap_or_default(),
                None => value.split([';', '#']).next().unwrap_or_default().trim(),
            };
            return Ok((!value.is_empty()).then(|| catch_domain::without_credentials(value)));
        }
    }
    Ok(None)
}

impl Engine {
    /// Places each conversation in `stranded`: in the project its parent ends up in, else in the
    /// project whose repository has the remote its agent recorded, else unclassified. A parent
    /// stranded in this pass is placed first, whatever the order; in a cycle of forks the one met
    /// again counts as not placed yet. Merges apply to where it goes, as to any other conversation.
    pub(crate) fn place_stranded(
        &mut self,
        assignments: &mut [(String, String, ProjectAssignment)],
        stranded: Vec<Stranded>,
        overrides: &ProjectOverrides,
        markers: &[&str],
    ) -> Result<(), EngineError> {
        if self.remote_roots.is_none() && stranded.iter().any(|session| session.repository_url.is_some()) {
            self.remote_roots = Some(self.read_remote_roots(markers)?);
        }
        let positions: HashMap<(String, String), usize> = if stranded.iter().any(|s| s.forked_from.is_some())
        {
            assignments
                .iter()
                .enumerate()
                .map(|(index, (agent, id, _))| ((agent.clone(), id.clone()), index))
                .collect()
        } else {
            HashMap::new()
        };
        let mut placing = Placing {
            stranded: stranded.into_iter().map(|s| (s.index, s)).collect(),
            positions,
            done: HashSet::new(),
        };
        let indexes: Vec<usize> = placing.stranded.keys().copied().collect();
        for index in indexes {
            self.place(index, assignments, &mut placing, overrides, &mut HashSet::new())?;
        }
        Ok(())
    }

    fn place(
        &self,
        index: usize,
        assignments: &mut [(String, String, ProjectAssignment)],
        placing: &mut Placing,
        overrides: &ProjectOverrides,
        visiting: &mut HashSet<usize>,
    ) -> Result<(), EngineError> {
        if placing.done.contains(&index) || !visiting.insert(index) {
            return Ok(());
        }
        let (repository_url, forked_from) = {
            let session = &placing.stranded[&index];
            (session.repository_url.clone(), session.forked_from.clone())
        };
        let agent = assignments[index].0.clone();
        let parent = match forked_from {
            Some(parent) => match placing.positions.get(&(agent.clone(), parent.clone())).copied() {
                Some(position) => {
                    if placing.stranded.contains_key(&position) {
                        self.place(position, assignments, placing, overrides, visiting)?;
                    }
                    match &assignments[position].2 {
                        ProjectAssignment::Project { root } => Some(root.clone()),
                        _ => None,
                    }
                }
                None => self
                    .store
                    .reader()
                    .session_project(&agent, &parent)?
                    .filter(|root| !root.is_empty() && root != PENDING_PROJECT_ID),
            },
            None => None,
        };
        let root = parent.or_else(|| {
            let key = remote_key(repository_url.as_deref()?)?;
            // Roots the user merged into one project are one place.
            let projects: BTreeSet<&String> = self
                .remote_roots
                .as_ref()?
                .get(&key)?
                .iter()
                .map(|root| overrides.merged.get(root).unwrap_or(root))
                .collect();
            let mut projects = projects.into_iter();
            match (projects.next(), projects.next()) {
                (Some(root), None) => Some(root.clone()),
                _ => None,
            }
        });
        let found = root.map_or(ProjectAssignment::Unclassified, |root| ProjectAssignment::Project { root });
        let (agent, id, assignment) = &mut assignments[index];
        *assignment = project::overridden(found, overrides, agent, id);
        placing.done.insert(index);
        Ok(())
    }

    /// Reads repositories confirmed without their remote once more, only to add it: the
    /// confirmed identity, and so what the user decided about it, stays. It runs after grouping on
    /// what grouping left of the sync's wait, at most [`REMOTE_READS`] at a time and not while any
    /// read is blocked, so it can neither delay grouping nor fill the workers behind a stalled
    /// share. A refused folder is not read until the user lets Catch in; a read that fails
    /// otherwise is given up after [`REMOTE_FAILURES`] tries, and at once when the directory is
    /// gone or empty. Returns whether it learned a remote.
    pub(crate) fn learn_remotes(&mut self) -> Result<bool, EngineError> {
        let pending = self.store.reader().remote_pending()?;
        if pending.is_empty() {
            return Ok(false);
        }
        let folders = Folders::read(self.store.reader(), &self.host)?;
        // The repository itself is read, not a working directory in it: one read answers for all
        // of them, and it answers while the repository is there even if they are all gone.
        let mut repositories: BTreeMap<String, Vec<Observation>> = BTreeMap::new();
        let mut git_dirs = HashSet::new();
        for cwd in pending {
            match self
                .store
                .reader()
                .observation(&cwd)?
                .filter(|seen| seen.status == ObservationStatus::Resolved)
            {
                Some(stored) => match repository_key(&stored) {
                    Some((key, apart)) if folders.observable(Path::new(&key)) => {
                        if apart {
                            git_dirs.insert(key.clone());
                        }
                        repositories.entry(key).or_default().push(stored);
                    }
                    Some(_) => {}
                    None => self.store.finish_remote_pending(&cwd)?,
                },
                None => self.store.finish_remote_pending(&cwd)?,
            }
        }
        if repositories.is_empty() || self.project_probes.stalled() {
            return Ok(false);
        }
        // Those not read yet in this run go first, so a few that keep waiting cannot take every
        // read; once all were read, the round starts again.
        if repositories.keys().all(|key| self.remote_tried.contains(key)) {
            self.remote_tried.clear();
        }
        let mut order: Vec<String> = repositories.keys().cloned().collect();
        order.sort_by_key(|key| self.remote_tried.contains(key));
        order.truncate(REMOTE_READS);
        self.remote_tried.extend(order.iter().cloned());
        let (apart, trees): (Vec<String>, Vec<String>) =
            order.into_iter().partition(|key| git_dirs.contains(key));
        let mut fresh = self.read_directories(&trees, false)?;
        fresh.extend(self.read_directories(&apart, true)?);
        let mut learned = false;
        for key in trees.into_iter().chain(apart) {
            let members = repositories.remove(&key).unwrap_or_default();
            let Some(fresh) = fresh.get(&key) else { continue };
            learned |= self.apply_remote_read(members, fresh)?;
        }
        Ok(learned)
    }

    /// Applies what reading their repository found about its remote to `members`, the working
    /// directories in it waiting for it. Returns whether it learned one.
    fn apply_remote_read(
        &mut self,
        members: Vec<Observation>,
        fresh: &Observation,
    ) -> Result<bool, EngineError> {
        let transient = if fresh.status == ObservationStatus::Resolved {
            match fresh.levels.first().filter(|level| level.git.is_some()) {
                Some(level) if level.remote.is_some() => {
                    for mut member in members {
                        if let Some(git) = member.levels.iter_mut().find(|level| level.git.is_some()) {
                            git.remote.clone_from(&level.remote);
                            git.remote_unread = None;
                        }
                        self.store.put_observation(&member, crate::now())?;
                    }
                    self.remote_roots = None;
                    return Ok(true);
                }
                // The config is in a folder the user has not let Catch into: it waits, as one is.
                Some(level) if level.remote_unread == Some(RemoteUnread::Refused) => return Ok(false),
                // The config is there but could not be read this time; or it has no origin.
                Some(level) => level.remote_unread.is_some(),
                // No Git entry there any more.
                None => false,
            }
        } else {
            match fresh.issue.as_ref().map(|issue| issue.reason) {
                // Asked of a folder the user has not let Catch into: nothing was read.
                Some(GroupingReason::AccessRequired) => return Ok(false),
                // Refused by the file system or too slow: it may answer later.
                Some(GroupingReason::PermissionDenied | GroupingReason::ReadFailed) => true,
                // The repository is gone or empty, or its Git metadata broken.
                _ => false,
            }
        };
        // The repository's failures are counted on the first of its working directories.
        if transient && self.store.fail_remote_read(&members[0].cwd)? < REMOTE_FAILURES {
            return Ok(false);
        }
        for member in &members {
            self.store.finish_remote_pending(&member.cwd)?;
        }
        Ok(false)
    }

    fn read_remote_roots(&self, markers: &[&str]) -> Result<RemoteRoots, EngineError> {
        let mut remotes = RemoteRoots::new();
        for observation in self.store.reader().observations_with_remote()? {
            if let Some((key, root)) = observed_remote(&observation, &self.host, markers) {
                remotes.entry(key).or_default().insert(root);
            }
        }
        Ok(remotes)
    }
}

#[cfg(test)]
mod remote_tests;
#[cfg(test)]
mod tests;
