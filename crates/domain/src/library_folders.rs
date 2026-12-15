//! Read-only navigation over registered Markdown files and current project metadata.
use crate::ProjectSummary;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum LibraryProjectState {
    Current,
    Hidden,
    Archived,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct LibraryProject {
    pub summary: ProjectSummary,
    pub state: LibraryProjectState,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct LibraryFolder {
    pub path: String,
    /// Manifest ownership, also retained when the project no longer exists in the index.
    pub project_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct LibraryFolders {
    pub folders: Vec<LibraryFolder>,
    /// Includes projects without generated files, so name disambiguation matches the project list.
    pub projects: Vec<LibraryProject>,
    pub initial: Option<String>,
    /// Portable path to stable manifest identity and redacted conversation title.
    pub files: std::collections::BTreeMap<String, (String, String)>,
}
