//! A read-only view of a current file referenced by a selected conversation message.
use serde::{Deserialize, Serialize};

use crate::SystemText;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ChatFileScope {
    pub agent: String,
    pub session_id: String,
    pub runtime_id: Option<String>,
    pub branch_id: Option<String>,
    /// An expected value, checked against the selected reader; never an authority to read a path.
    pub cwd: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum ChatFileReferenceKind {
    InlineCode,
    Link,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ChatFileReference {
    pub path: String,
    pub line: Option<u32>,
    /// One-based UTF-16 code units, as used by the WebView's selection API.
    pub column: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum ChatFileLocation {
    Visible,
    OutsidePreview,
    OutsideFile,
    OutsideLine,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ChatFilePreview {
    /// The resolved full path. This is the current file, not its contents at conversation time.
    pub path: String,
    /// Present only for a validated raster image. Text/line fields are empty in that case.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_data_url: Option<String>,
    pub text: String,
    pub first_line: u32,
    pub last_line: u32,
    pub truncated: bool,
    pub requested: ChatFileReference,
    pub location: ChatFileLocation,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "code", rename_all = "snake_case")]
pub enum ChatFileIssue {
    ScopeChanged,
    ReferenceChanged,
    HistoryUnavailable,
    ExcludedConversation,
    InvalidReference,
    MissingDirectory,
    OutsideScope,
    Ambiguous,
    SearchLimit,
    NotFoundInSearch,
    MissingFile,
    NotFile,
    NonText,
    UnsupportedImage,
    MalformedImage,
    ImageTooLarge,
    ReadFailed { detail: SystemText },
}
