use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// What was seen on disk for a session's working directory: each directory from it upwards,
/// stopping before the home directory and container folders. Grouping rules run over this record
/// again on every rebuild, so a rule can change without the directories still existing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Observation {
    pub cwd: String,
    pub status: ObservationStatus,
    /// Starts with the working directory itself.
    pub levels: Vec<DirLevel>,
    /// An incomplete read must not become a confirmed project identity.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub issue: Option<GroupingIssue>,
    /// Legacy directory-only identities may be checked for emptiness without discarding their
    /// confirmed identity if the directory has already disappeared.
    #[serde(default, skip_serializing_if = "is_false")]
    pub needs_recheck: bool,
}

impl Observation {
    /// The nearest directory with a Git entry, including a linked worktree's own directory.
    pub fn working_tree(&self) -> Option<&str> {
        self.levels.iter().find(|level| level.git.is_some()).map(|level| level.dir.as_str())
    }
}

fn is_false(value: &bool) -> bool {
    !value
}

/// Reserved list/filter id for conversations whose project identity is not confirmed. Project
/// roots are absolute paths, so this cannot collide with a directory or the unclassified id.
pub const PENDING_PROJECT_ID: &str = "?";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct GroupingIssue {
    pub reason: GroupingReason,
    pub path: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum GroupingReason {
    AccessRequired,
    PermissionDenied,
    Missing,
    InvalidGit,
    MissingMetadata,
    ReadFailed,
}

/// Only `Resolved` observations are final; the others are observed again later.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ObservationStatus {
    Resolved,
    Missing,
    PermissionDenied,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DirLevel {
    pub dir: String,
    pub git: Option<GitEntry>,
    /// Names of project marker files or directories present here.
    pub markers: Vec<String>,
    /// The `origin` URL in the Git config of the repository found here, which names the project
    /// a conversation belonged to after its working directory is gone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote: Option<String>,
    /// Why the repository's Git config, which is there, could not be read: its remote is unknown
    /// rather than absent and is read again later.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_unread: Option<RemoteUnread>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RemoteUnread {
    /// The file system refused the read or it failed.
    Failed,
    /// It is in a folder macOS protects that the user has not let Catch into yet.
    Refused,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum GitEntry {
    /// A `.git` directory: the root of a repository.
    Repository,
    /// A `.git` file (worktree or submodule). `common_dir` is the main repository's git directory
    /// when the entry is a worktree.
    Linked { common_dir: Option<String> },
    /// An existing git directory without `commondir`, as used by a submodule.
    Submodule,
}

/// The working tree that owns a git directory: the parent of `.git`, or the directory itself for
/// a bare repository.
pub fn main_repository(common_dir: &str) -> String {
    let path = Path::new(common_dir);
    match (path.file_name(), path.parent()) {
        (Some(name), Some(parent)) if name == ".git" => parent.to_string_lossy().into_owned(),
        _ => common_dir.to_owned(),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectAssignment {
    Project {
        root: String,
    },
    /// Sessions started in the home directory, a container folder or a file system root.
    Unclassified,
    Pending,
}

/// What the user changed about a project (PRD FR-20). It lives only in Catch.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ProjectEdit {
    /// Shown instead of the directory's name.
    pub name: Option<String>,
    /// A color name from the UI's palette.
    pub color: Option<String>,
    /// What the project is for, in the user's words.
    pub purpose: Option<String>,
    /// The project stays out of the project list and the list of all conversations.
    pub hidden: bool,
}

/// One thing the user changes about a project; what they set before for the rest stays.
/// `None` for the name or the purpose puts back what Catch finds by itself.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", content = "value", rename_all = "snake_case")]
pub enum ProjectChange {
    Name(Option<String>),
    Color(Option<String>),
    Purpose(Option<String>),
    Hidden(bool),
}

/// The user's decisions that win over grouping (ADR-0001 §7, rule 1).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ProjectOverrides {
    /// Conversations put into a project by hand, by (agent, session id).
    pub assigned: HashMap<(String, String), String>,
    /// Projects merged into another, by project id. A target is never merged itself.
    pub merged: HashMap<String, String>,
    /// Hiding a former working-directory project stays effective while its identity is pending.
    pub hidden: HashSet<String>,
}

/// A folder macOS asks the user about before an app reads in it (ADR-0011). Projects kept there
/// are read only once the user chose to let Catch in, so the system never asks out of the blue.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum ProtectedFolder {
    Desktop,
    Documents,
    Downloads,
    IcloudDrive,
}

impl ProtectedFolder {
    pub const ALL: [Self; 4] = [Self::Desktop, Self::Documents, Self::Downloads, Self::IcloudDrive];

    /// Where the folder is in the home directory `home`.
    pub fn path(self, home: &Path) -> PathBuf {
        home.join(match self {
            Self::Desktop => "Desktop",
            Self::Documents => "Documents",
            Self::Downloads => "Downloads",
            Self::IcloudDrive => "Library/Mobile Documents/com~apple~CloudDocs",
        })
    }
}

/// What macOS answered the last time Catch read in a protected folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum FolderAccessState {
    /// Catch has not read there, so reading now would make macOS ask.
    NotRequested,
    Allowed,
    /// macOS refuses without asking again; only System Settings changes that.
    Denied,
}

/// A protected folder that holds listed projects, and whether Catch may read there.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct FolderAccess {
    pub folder: ProtectedFolder,
    pub state: FolderAccessState,
    /// The listed projects whose directory is in the folder, as in [`crate::ProjectSummary`].
    pub project_ids: Vec<String>,
}

/// A remote URL without the user and password some URLs carry, which Catch has no use for and
/// does not keep: `https://bot:token@host/org/app.git` gives `https://host/org/app.git`.
pub fn without_credentials(url: &str) -> String {
    match url.split_once("://") {
        Some((scheme, rest)) => {
            let (authority, path) = rest.split_once('/').map_or((rest, None), |(a, p)| (a, Some(p)));
            let host = authority.rsplit_once('@').map_or(authority, |(_, host)| host);
            path.map_or_else(|| format!("{scheme}://{host}"), |path| format!("{scheme}://{host}/{path}"))
        }
        None => url.to_owned(),
    }
}
