use serde::{Deserialize, Serialize};

/// The two kinds of anonymous reports the user can turn off on their own (ADR-0009 §3).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum TelemetryStream {
    /// 上传错误诊断
    Diagnostics,
    /// 发送使用情况统计
    Usage,
}

/// What settings shows about reporting in a build that reports.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct TelemetrySettings {
    pub diagnostics: bool,
    pub usage: bool,
    /// The first eight characters of the diagnostics identifier, for a user to quote; absent while
    /// diagnostics are off, since no identifier exists then.
    pub diagnostic_id: Option<String>,
}

/// Usage the UI reports (docs/TELEMETRY.md): closed values and counts only. The shell checks the
/// agent against the agents it knows before anything is recorded.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum UiUsage {
    /// A conversation is shown, opened from `from`.
    ConversationOpened { agent: String, from: crate::UiPage },
    /// A search result is opened; `rank` counts from 1 within its section.
    SearchResultOpened { rank: u32 },
    /// Context was put on the clipboard.
    ContextCopied { what: CopiedContext },
    /// An in-app update is about to install; its outcome is counted at the next launch, since the
    /// installer may exit Catch before the UI could report it.
    UpdateStarting,
    /// The in-app update install failed.
    UpdateFailed,
}

/// What context was copied.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum CopiedContext {
    Conversation,
    Project,
    Today,
    Prompt,
}
