//! Project grouping (ADR-0001 §7): `observe` reads the disk, `resolve` decides from what was
//! observed. Rebuilding the index runs `resolve` again over archived observations, so the rules
//! can change without the directories still existing.

use std::io;
use std::path::{Component, Path, PathBuf};

use catch_domain::{
    DirLevel, GitEntry, GroupingIssue, GroupingReason, HostEnv, Observation, ObservationStatus,
    ProjectAssignment, ProjectOverrides, RemoteUnread, main_repository,
};

#[cfg(test)]
#[path = "project_regression_tests.rs"]
mod regression_tests;

#[cfg(test)]
#[path = "project_shared_tests.rs"]
mod shared_tests;

/// Files that mark the root of a project wherever they are found.
const MARKERS: &[&str] = &[
    "package.json",
    "Cargo.toml",
    "pyproject.toml",
    "go.mod",
    "pom.xml",
    "build.gradle",
    "build.gradle.kts",
    "Gemfile",
    "composer.json",
    "Package.swift",
    "deno.json",
    "mix.exs",
    "CMakeLists.txt",
];

/// Folders that hold unrelated things; the upward search stops before them.
fn containers(host: &HostEnv) -> Vec<PathBuf> {
    let home = &host.home;
    vec![
        home.clone(),
        home.join("Desktop"),
        home.join("Documents"),
        home.join("Downloads"),
        home.join("Library/Mobile Documents/com~apple~CloudDocs"),
    ]
}

/// Reads `.git` entries and markers from the working directory upwards. Never runs `git`:
/// `git status` writes `.git/index` and repository config can run commands.
#[cfg(test)]
pub(crate) fn observe(cwd: &Path, host: &HostEnv, cwd_markers: &[&str]) -> Observation {
    observe_with(cwd, host, cwd_markers, &|_| true)
}

/// The policy is checked for every path, including Git metadata outside the working directory.
pub(crate) fn observe_with(
    cwd: &Path,
    host: &HostEnv,
    cwd_markers: &[&str],
    readable: &impl Fn(&Path) -> bool,
) -> Observation {
    let mut seen = Observation {
        cwd: cwd.to_string_lossy().into_owned(),
        status: ObservationStatus::Resolved,
        levels: Vec::new(),
        issue: None,
        needs_recheck: false,
    };
    let read = || -> Result<Vec<DirLevel>, GroupingIssue> {
        admitted(cwd, readable)?;
        let metadata = std::fs::metadata(cwd).map_err(|e| read_issue(cwd, &e))?;
        if !metadata.is_dir() {
            return Err(issue(cwd, GroupingReason::Missing));
        }
        let stops = containers(host);
        let mut levels = Vec::new();
        for current in cwd.ancestors() {
            if current.parent().is_none() || stops.iter().any(|stop| stop == current) {
                break;
            }
            admitted(current, readable)?;
            levels.push(level(current, cwd_markers, readable)?);
        }
        // An empty directory left after a worktree was cleaned up proves no project identity.
        if !levels.is_empty() && levels.iter().all(|l| l.git.is_none() && l.markers.is_empty()) {
            let mut entries = std::fs::read_dir(cwd).map_err(|e| read_issue(cwd, &e))?;
            match entries.next() {
                None => return Err(issue(cwd, GroupingReason::MissingMetadata)),
                Some(Err(err)) => return Err(read_issue(cwd, &err)),
                Some(Ok(_)) => {}
            }
        }
        Ok(levels)
    };
    match read() {
        Ok(levels) => seen.levels = levels,
        Err(issue) => {
            seen.status = match issue.reason {
                GroupingReason::AccessRequired | GroupingReason::PermissionDenied => {
                    ObservationStatus::PermissionDenied
                }
                _ => ObservationStatus::Missing,
            };
            seen.issue = Some(issue);
        }
    }
    seen
}

pub(crate) fn issue(path: &Path, reason: GroupingReason) -> GroupingIssue {
    GroupingIssue { reason, path: path.to_string_lossy().into_owned() }
}

pub(crate) fn read_issue(path: &Path, err: &io::Error) -> GroupingIssue {
    issue(
        path,
        match err.kind() {
            io::ErrorKind::PermissionDenied => GroupingReason::PermissionDenied,
            io::ErrorKind::NotFound | io::ErrorKind::NotADirectory => GroupingReason::Missing,
            _ => GroupingReason::ReadFailed,
        },
    )
}

pub(crate) fn admitted(path: &Path, readable: &impl Fn(&Path) -> bool) -> Result<(), GroupingIssue> {
    if readable(path) { Ok(()) } else { Err(issue(path, GroupingReason::AccessRequired)) }
}

fn level(
    dir: &Path,
    cwd_markers: &[&str],
    readable: &impl Fn(&Path) -> bool,
) -> Result<DirLevel, GroupingIssue> {
    let git_file = dir.join(".git");
    let (git, config) = match std::fs::symlink_metadata(&git_file) {
        Ok(meta) => {
            let (file, meta) = follow_git_link(git_file, meta, readable)?;
            if meta.is_dir() {
                (Some(GitEntry::Repository), Some(file.join("config")))
            } else {
                let linked = linked_git(dir, &file, readable)?;
                let config = match &linked {
                    GitEntry::Linked { common_dir: Some(common) } => Some(Path::new(common).join("config")),
                    _ => None,
                };
                (Some(linked), config)
            }
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => (None, None),
        Err(err) => return Err(read_issue(dir, &err)),
    };
    // The remote only helps place conversations whose directory is gone; failing to read it
    // leaves the project's own identity as it is.
    let (remote, remote_unread) = match config.map(|config| config_remote(config, readable)) {
        None | Some(Ok(None)) => (None, None),
        Some(Ok(Some(remote))) => (Some(remote), None),
        Some(Err(unread)) => (None, Some(unread)),
    };
    let mut markers = Vec::new();
    for name in MARKERS.iter().chain(cwd_markers) {
        match std::fs::symlink_metadata(dir.join(name)) {
            Ok(_) => markers.push((*name).to_owned()),
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => return Err(read_issue(dir, &err)),
        }
    }
    Ok(DirLevel { dir: dir.to_string_lossy().into_owned(), git, markers, remote, remote_unread })
}

/// The origin remote in the Git config at `config`, or none when there is no config or no origin.
/// The config and, when it is a link, each target are admitted before any read, as the other
/// `.git` entries are.
pub(crate) fn config_remote(
    config: PathBuf,
    readable: &impl Fn(&Path) -> bool,
) -> Result<Option<String>, RemoteUnread> {
    admitted(&config, readable).map_err(|_| RemoteUnread::Refused)?;
    let meta = match std::fs::symlink_metadata(&config) {
        Ok(meta) => meta,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(RemoteUnread::Failed),
    };
    let (config, _) = follow_git_link(config, meta, readable).map_err(|issue| match issue.reason {
        GroupingReason::AccessRequired => RemoteUnread::Refused,
        _ => RemoteUnread::Failed,
    })?;
    crate::scratch::origin_url(&config)
}

/// Resolve each link explicitly, admitting its target before any metadata read follows it.
fn follow_git_link(
    mut file: PathBuf,
    mut metadata: std::fs::Metadata,
    readable: &impl Fn(&Path) -> bool,
) -> Result<(PathBuf, std::fs::Metadata), GroupingIssue> {
    let mut visited = std::collections::HashSet::new();
    while metadata.file_type().is_symlink() {
        if !visited.insert(file.clone()) {
            return Err(issue(&file, GroupingReason::InvalidGit));
        }
        let target = std::fs::read_link(&file).map_err(|err| read_issue(&file, &err))?;
        file = normalize(&file.parent().unwrap_or(Path::new("")).join(target));
        admitted(&file, readable)?;
        metadata = std::fs::symlink_metadata(&file).map_err(|err| read_issue(&file, &err))?;
    }
    Ok((file, metadata))
}

fn linked_git(dir: &Path, file: &Path, readable: &impl Fn(&Path) -> bool) -> Result<GitEntry, GroupingIssue> {
    let text = std::fs::read_to_string(file).map_err(|e| read_issue(file, &e))?;
    let git_dir = text
        .trim()
        .strip_prefix("gitdir:")
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .ok_or_else(|| issue(file, GroupingReason::InvalidGit))?;
    let git_dir = normalize(&dir.join(git_dir));
    admitted(&git_dir, readable)?;
    // NotFound for commondir means submodule only when the git directory itself exists.
    let meta = std::fs::metadata(&git_dir).map_err(|e| read_issue(&git_dir, &e))?;
    if !meta.is_dir() {
        return Err(issue(&git_dir, GroupingReason::InvalidGit));
    }
    let common_file = git_dir.join("commondir");
    let common = match std::fs::read_to_string(&common_file) {
        Ok(common) if !common.trim().is_empty() => common,
        Ok(_) => return Err(issue(&common_file, GroupingReason::InvalidGit)),
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(GitEntry::Submodule),
        Err(err) => return Err(read_issue(&common_file, &err)),
    };
    Ok(GitEntry::Linked {
        common_dir: Some(normalize(&git_dir.join(common.trim())).to_string_lossy().into_owned()),
    })
}

/// Removes `.` and `..` without touching the disk.
fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// Decides a session's project from an observation of its working directory.
pub(crate) fn resolve(observation: &Observation, host: &HostEnv, cwd_markers: &[&str]) -> ProjectAssignment {
    if matches!(resolve_unobserved(&observation.cwd, host), ProjectAssignment::Unclassified) {
        return ProjectAssignment::Unclassified;
    }
    if observation.status != ObservationStatus::Resolved {
        return ProjectAssignment::Pending;
    }
    resolve_from(&observation.cwd, &observation.levels, host, cwd_markers)
}

/// A historical fallback directory alone does not prove that it was a project rather than a
/// cleaned-up worktree. Recovery requires recorded Git or recognized project-marker evidence.
pub(crate) fn historical_root(observation: &Observation, host: &HostEnv, markers: &[&str]) -> Option<String> {
    if observation.status != ObservationStatus::Resolved
        || observation.needs_recheck
        || observation.issue.is_some()
    {
        return None;
    }
    let evidence = observation.levels.iter().enumerate().any(|(depth, level)| {
        level.git.is_some()
            || level.markers.iter().any(|marker| {
                MARKERS.contains(&marker.as_str()) || (depth == 0 && markers.contains(&marker.as_str()))
            })
    });
    match resolve(observation, host, markers) {
        ProjectAssignment::Project { root } if evidence && Path::new(&root).is_absolute() => Some(root),
        _ => None,
    }
}

/// Failed reads retain historical directory facts for applying explicit user decisions. The
/// unresolved status still prevents these facts from confirming an automatic assignment.
pub(crate) fn retain_evidence(fresh: &mut Observation, previous: Option<&Observation>) {
    if fresh.status != ObservationStatus::Resolved
        && fresh.levels.is_empty()
        && let Some(previous) = previous
    {
        fresh.levels.clone_from(&previous.levels);
    }
}

/// A complete read of shared worktree metadata also completes its archived sibling facts.
/// Only the same recorded ancestor and Git entry kind qualify; unrelated paths prove nothing.
pub(crate) fn complete_from(observation: &mut Observation, known: &Observation) -> bool {
    if observation.status == ObservationStatus::Resolved || known.status != ObservationStatus::Resolved {
        return false;
    }
    let mut changed = false;
    for level in &mut observation.levels {
        if matches!(level.git, Some(GitEntry::Linked { common_dir: None }))
            && let Some(complete) = known.levels.iter().find(|complete| {
                complete.dir == level.dir
                    && matches!(complete.git, Some(GitEntry::Linked { common_dir: Some(_) }))
            })
        {
            level.git.clone_from(&complete.git);
            level.remote.clone_from(&complete.remote);
            level.remote_unread = complete.remote_unread;
            changed = true;
        }
    }
    if changed
        && !observation
            .levels
            .iter()
            .any(|level| matches!(level.git, Some(GitEntry::Linked { common_dir: None })))
    {
        observation.status = ObservationStatus::Resolved;
        observation.issue = None;
        observation.needs_recheck = false;
    }
    changed
}

/// The original root an existing merge/hide decision may refer to, before its target was
/// projected into the index. This never establishes a new automatic project identity.
pub(crate) fn decision_root(observation: &Observation, host: &HostEnv, markers: &[&str]) -> Option<String> {
    if observation.levels.is_empty() {
        return None;
    }
    if let Some((level, GitEntry::Linked { common_dir: None })) =
        observation.levels.iter().find_map(|level| level.git.as_ref().map(|git| (level, git)))
    {
        return Some(level.dir.clone());
    }
    match resolve_from(&observation.cwd, &observation.levels, host, markers) {
        ProjectAssignment::Project { root } => Some(root),
        _ => None,
    }
}

/// Without a readable observation, only container directories are known to be unclassified;
/// other directories wait for a project identity (ADR-0011).
pub fn resolve_unobserved(cwd: &str, host: &HostEnv) -> ProjectAssignment {
    let found = resolve_from(cwd, &[], host, &[]);
    if matches!(found, ProjectAssignment::Unclassified) { found } else { ProjectAssignment::Pending }
}

fn resolve_from(
    cwd_text: &str,
    levels: &[DirLevel],
    host: &HostEnv,
    cwd_markers: &[&str],
) -> ProjectAssignment {
    let cwd = Path::new(cwd_text);
    if cwd.parent().is_none() || containers(host).iter().any(|c| c == cwd) {
        return ProjectAssignment::Unclassified;
    }
    let project = |root: &str| ProjectAssignment::Project { root: root.to_owned() };
    if let Some((level, git)) = levels.iter().find_map(|l| l.git.as_ref().map(|g| (l, g))) {
        return match git {
            GitEntry::Linked { common_dir: Some(common) } => project(&main_repository(common)),
            GitEntry::Linked { common_dir: None } => ProjectAssignment::Pending,
            _ => project(&level.dir),
        };
    }
    let marked = levels.iter().enumerate().find(|(depth, level)| {
        level.markers.iter().any(|marker| {
            MARKERS.contains(&marker.as_str()) || (*depth == 0 && cwd_markers.contains(&marker.as_str()))
        })
    });
    match marked {
        Some((_, level)) => project(&level.dir),
        None => project(cwd_text),
    }
}

/// Applies the user's decisions to a session's project found by [`resolve`]: a conversation put
/// into a project by hand goes there, and a merged project shows as the one it was merged into.
pub fn overridden(
    found: ProjectAssignment,
    overrides: &ProjectOverrides,
    agent: &str,
    session_id: &str,
) -> ProjectAssignment {
    let root = match overrides.assigned.get(&(agent.to_owned(), session_id.to_owned())) {
        Some(root) => root.clone(),
        None => match found {
            ProjectAssignment::Project { root } => root,
            ProjectAssignment::Unclassified | ProjectAssignment::Pending => return found,
        },
    };
    let root = overrides.merged.get(&root).cloned().unwrap_or(root);
    ProjectAssignment::Project { root }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{at, touch};

    fn host(home: &Path) -> HostEnv {
        HostEnv { home: home.to_path_buf(), vars: Default::default() }
    }

    fn root_of(cwd: &Path, host: &HostEnv) -> ProjectAssignment {
        let markers = ["CLAUDE.md", "AGENTS.md", ".claude"];
        resolve(&observe(cwd, host, &markers), host, &markers)
    }

    fn project(path: &Path) -> ProjectAssignment {
        ProjectAssignment::Project { root: path.to_string_lossy().into_owned() }
    }

    #[test]
    fn the_search_stops_before_home_and_container_folders() {
        let home = tempfile::tempdir().unwrap();
        let host = host(home.path());
        // Every Claude Code user has ~/.claude, and some keep dotfiles in a repository at ~.
        std::fs::create_dir_all(home.path().join(".claude")).unwrap();
        std::fs::create_dir_all(home.path().join(".git")).unwrap();
        let loose = at(home.path(), &["Downloads", "notes"]);
        std::fs::create_dir_all(&loose).unwrap();
        touch(&loose.join("notes.txt"), "notes");
        assert_eq!(root_of(&loose, &host), project(&loose));
        assert_eq!(root_of(home.path(), &host), ProjectAssignment::Unclassified);
        assert_eq!(root_of(&home.path().join("Downloads"), &host), ProjectAssignment::Unclassified);
    }

    #[test]
    fn repositories_worktrees_and_markers() {
        let home = tempfile::tempdir().unwrap();
        let host = host(home.path());
        let repo = at(home.path(), &["work", "app"]);
        std::fs::create_dir_all(at(&repo, &[".git", "worktrees", "fix"])).unwrap();
        touch(&at(&repo, &[".git", "worktrees", "fix", "commondir"]), "../..\n");
        let worktree = at(home.path(), &["work", "app-fix"]);
        touch(
            &worktree.join(".git"),
            &format!("gitdir: {}\n", at(&repo, &[".git", "worktrees", "fix"]).display()),
        );
        std::fs::create_dir_all(repo.join("src")).unwrap();
        assert_eq!(root_of(&repo.join("src"), &host), project(&repo));
        assert_eq!(root_of(&worktree, &host), project(&repo));
        let worktree_name = worktree.to_string_lossy();
        assert_eq!(observe(&worktree.join("src"), &host, &[]).working_tree(), None, "not created yet");
        std::fs::create_dir_all(worktree.join("src")).unwrap();
        assert_eq!(observe(&worktree.join("src"), &host, &[]).working_tree(), Some(worktree_name.as_ref()));

        let site = at(home.path(), &["work", "site"]);
        touch(&site.join("package.json"), "{}");
        std::fs::create_dir_all(site.join("docs")).unwrap();
        assert_eq!(root_of(&site.join("docs"), &host), project(&site));

        // A CLAUDE.md in a folder of many projects does not make it one project.
        touch(&at(home.path(), &["work", "CLAUDE.md"]), "shared rules");
        let scratch = at(home.path(), &["work", "scratch"]);
        std::fs::create_dir_all(&scratch).unwrap();
        assert_eq!(root_of(&scratch, &host), project(&scratch));
    }

    #[test]
    fn a_missing_directory_is_observed_again_later() {
        let home = tempfile::tempdir().unwrap();
        let observation = observe(&home.path().join("gone"), &host(home.path()), &[]);
        assert_eq!(observation.status, ObservationStatus::Missing);
    }
}
