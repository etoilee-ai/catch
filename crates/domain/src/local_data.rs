use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum DataPreview {
    Storage,
    Markdown,
    All,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum DataFolder {
    Profile,
    Archive,
    Index,
    Markdown,
    Backups,
    Damaged,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct LocalData {
    pub root: String,
    pub library: Option<String>,
    pub previous_libraries: Vec<String>,
    pub unavailable_libraries: Vec<String>,
    pub projects: u32,
    pub sessions: u32,
    pub files: u32,
    pub unchanged: u32,
    pub backups: u32,
    pub damaged: bool,
    pub paused: bool,
    pub confirmation: Option<String>,
    #[cfg_attr(feature="specta",specta(type=f64))]
    pub archive_bytes: u64,
    #[cfg_attr(feature="specta",specta(type=f64))]
    pub index_bytes: u64,
    #[cfg_attr(feature="specta",specta(type=f64))]
    pub backup_bytes: u64,
    #[cfg_attr(feature="specta",specta(type=f64))]
    pub markdown_bytes: u64,
    #[cfg_attr(feature="specta",specta(type=f64))]
    pub unchanged_bytes: u64,
}
