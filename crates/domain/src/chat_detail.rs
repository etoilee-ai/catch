//! On-demand detail projections; the retained diagnostic payload stays unchanged.

use serde::{Deserialize, Serialize};

use crate::ChatTerminal;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ChatDetail {
    pub raw: String,
    pub view: ChatDetailView,
    pub copy: ChatDetailText,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ChatDetailText {
    Raw,
    Prefix { utf16: u32 },
    Slice { start_utf16: u32, end_utf16: u32 },
    // The view's text blocks joined with blank lines; only used when every block is text.
    TextBlocks,
    Owned { text: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ChatDetailView {
    Text { text: ChatDetailText, terminal: Option<ChatTerminal> },
    Blocks { blocks: Vec<ChatDetailBlock>, render_raw: bool },
    Image { mime_type: String, data: ChatDetailText },
    InvalidImage { reason: ChatImageProblem },
    Raw,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum ChatImageProblem {
    Invalid,
    TooLarge,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ChatDetailBlock {
    Text { text: String },
    FileDiff { path: String, old_text: Option<String>, new_text: String },
    Unknown { json: String },
}
