//! State of the on-disk Markdown reading library.
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MarkdownGeneration {
    #[default]
    Preparing,
    Generating {
        checked: u32,
        total: u32,
    },
    Current,
    Paused,
    Failed,
}
