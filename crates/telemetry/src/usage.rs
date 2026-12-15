//! The usage events of docs/TELEMETRY.md. Each carries closed values and counts, and counts and
//! durations leave the machine only as buckets. [`catalog`] is what `cargo xtask gen` renders
//! into that file, so the document and the code cannot drift apart.

use catch_domain::{ArtifactPreview, ChatRunEnd, CopiedContext, UiPage};
use serde_json::{Map, Value, json};

pub enum Usage {
    AppOpened,
    FirstRunCompleted,
    /// `duration_ms` runs from the launch to the end of its first successful sync.
    LaunchSyncCompleted {
        duration_ms: u64,
        files: u64,
        unreadable_files: u64,
    },
    SourceLocationChosen {
        agent: String,
        reset: bool,
    },
    ConversationOpened {
        agent: String,
        from: UiPage,
    },
    SearchPerformed {
        results: u64,
    },
    SearchResultOpened {
        rank: u64,
    },
    ArtifactPreviewed {
        shown: ArtifactShown,
    },
    ContextCopied {
        what: CopiedContext,
    },
    ResumedInAgent {
        agent: String,
        launched: bool,
    },
    /// `duration_ms` is `None` when this launch did not see the turn start.
    NativeChatTurnFinished {
        agent: String,
        outcome: TurnOutcome,
        duration_ms: Option<u64>,
    },
    UpdateInstalled {
        installed: bool,
    },
}

/// How a file preview came out.
#[derive(Clone, Copy)]
pub enum ArtifactShown {
    Text,
    Document,
    Image,
    Unavailable,
}

impl From<&ArtifactPreview> for ArtifactShown {
    fn from(preview: &ArtifactPreview) -> Self {
        match preview {
            ArtifactPreview::Text { .. } => Self::Text,
            ArtifactPreview::Image { .. } => Self::Image,
            ArtifactPreview::Document { .. } => Self::Document,
            ArtifactPreview::Unavailable | ArtifactPreview::DocumentUnavailable { .. } => Self::Unavailable,
        }
    }
}

/// How a native chat turn ended (ADR-0007), without its reason.
#[derive(Clone, Copy)]
pub enum TurnOutcome {
    Completed,
    Failed,
    Stopped,
    Lost,
    Quit,
}

impl From<&ChatRunEnd> for TurnOutcome {
    fn from(end: &ChatRunEnd) -> Self {
        match end {
            ChatRunEnd::Completed => Self::Completed,
            ChatRunEnd::Failed { .. } => Self::Failed,
            ChatRunEnd::Stopped => Self::Stopped,
            ChatRunEnd::Lost { .. } => Self::Lost,
            ChatRunEnd::Quit => Self::Quit,
        }
    }
}

/// One row per event: its name, when it is recorded and its properties.
const CATALOG: [(&str, &str, &str); 12] = [
    ("app_opened", "once per launch", "none"),
    ("first_run_completed", "the first-run guide is finished", "none"),
    (
        "launch_sync_completed",
        "the first successful sync of a launch",
        "`duration` from the launch, `files` (count of session files seen), `unreadable_files` (count)",
    ),
    (
        "source_location_chosen",
        "the user picks or resets an agent's session location",
        "`agent`, `how`: `chosen`, `reset`",
    ),
    (
        "conversation_opened",
        "a conversation is shown in the projects page",
        "`agent`, `from`: the page the user was on (`home`, `projects`, `artifacts`, `prompts`, `search`, `settings`)",
    ),
    (
        "search_performed",
        "a settled query other than the last one counted is searched (a sync reloading the results is not counted)",
        "`results` (count)",
    ),
    ("search_result_opened", "a search result is opened", "`rank` within its section"),
    (
        "artifact_previewed",
        "a file other than the last one counted is previewed (a sync reloading the preview is not counted)",
        "`shown`: `text`, `document`, `image`, `unavailable`",
    ),
    (
        "context_copied",
        "context is put on the clipboard",
        "`what`: `conversation`, `project`, `today`, `prompt`",
    ),
    (
        "resumed_in_agent",
        "a conversation is handed to another agent",
        "`agent` (the one it went to), `outcome`: `launched`, `failed`",
    ),
    (
        "native_chat_turn_finished",
        "a native chat turn ends (ADR-0007)",
        "`agent`, `outcome`: `completed`, `failed`, `stopped`, `lost`, `quit`, `duration` (absent when the start was before this launch)",
    ),
    (
        "update_installed",
        "an in-app update ends: `failed` when its install fails, otherwise at the next launch, `installed` when the version changed and `failed` when it did not",
        "`outcome`: `installed`, `failed`",
    ),
];

/// The usage events as the Markdown table of docs/TELEMETRY.md.
pub fn catalog() -> String {
    let mut out = String::from("| Event | When | Properties |\n|---|---|---|\n");
    for (name, when, properties) in CATALOG {
        out.push_str(&format!("| `{name}` | {when} | {properties} |\n"));
    }
    out
}

impl Usage {
    pub(crate) fn name(&self) -> &'static str {
        match self {
            Self::AppOpened => "app_opened",
            Self::FirstRunCompleted => "first_run_completed",
            Self::LaunchSyncCompleted { .. } => "launch_sync_completed",
            Self::SourceLocationChosen { .. } => "source_location_chosen",
            Self::ConversationOpened { .. } => "conversation_opened",
            Self::SearchPerformed { .. } => "search_performed",
            Self::SearchResultOpened { .. } => "search_result_opened",
            Self::ArtifactPreviewed { .. } => "artifact_previewed",
            Self::ContextCopied { .. } => "context_copied",
            Self::ResumedInAgent { .. } => "resumed_in_agent",
            Self::NativeChatTurnFinished { .. } => "native_chat_turn_finished",
            Self::UpdateInstalled { .. } => "update_installed",
        }
    }

    pub(crate) fn properties(&self) -> Map<String, Value> {
        let value = match self {
            Self::AppOpened | Self::FirstRunCompleted => json!({}),
            Self::LaunchSyncCompleted { duration_ms, files, unreadable_files } => json!({
                "duration": duration(*duration_ms),
                "files": count(*files),
                "unreadable_files": count(*unreadable_files),
            }),
            Self::SourceLocationChosen { agent: id, reset } => {
                json!({ "agent": agent(id), "how": if *reset { "reset" } else { "chosen" } })
            }
            Self::ConversationOpened { agent: id, from } => json!({ "agent": agent(id), "from": from }),
            Self::SearchPerformed { results } => json!({ "results": count(*results) }),
            Self::SearchResultOpened { rank: at } => json!({ "rank": rank(*at) }),
            Self::ArtifactPreviewed { shown } => json!({ "shown": match shown {
                ArtifactShown::Text => "text",
                ArtifactShown::Document => "document",
                ArtifactShown::Image => "image",
                ArtifactShown::Unavailable => "unavailable",
            } }),
            Self::ContextCopied { what } => json!({ "what": what }),
            Self::ResumedInAgent { agent: id, launched } => {
                json!({ "agent": agent(id), "outcome": if *launched { "launched" } else { "failed" } })
            }
            Self::NativeChatTurnFinished { agent: id, outcome, duration_ms } => {
                let mut properties = json!({
                    "agent": agent(id),
                    "outcome": match outcome {
                        TurnOutcome::Completed => "completed",
                        TurnOutcome::Failed => "failed",
                        TurnOutcome::Stopped => "stopped",
                        TurnOutcome::Lost => "lost",
                        TurnOutcome::Quit => "quit",
                    },
                });
                if let (Some(ms), Value::Object(map)) = (duration_ms, &mut properties) {
                    map.insert("duration".into(), json!(duration(*ms)));
                }
                properties
            }
            Self::UpdateInstalled { installed } => {
                json!({ "outcome": if *installed { "installed" } else { "failed" } })
            }
        };
        match value {
            Value::Object(map) => map,
            _ => Map::new(),
        }
    }
}

/// An agent id as the registry writes them; anything else is reported as `other`.
fn agent(id: &str) -> &str {
    let valid = (1..=32).contains(&id.len())
        && id.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
    if valid { id } else { "other" }
}

/// The count bucket of docs/TELEMETRY.md.
pub(crate) fn count(n: u64) -> &'static str {
    match n {
        0 => "0",
        1 => "1",
        2..=5 => "2-5",
        6..=20 => "6-20",
        21..=100 => "21-100",
        101..=500 => "101-500",
        _ => "501+",
    }
}

/// The duration bucket of docs/TELEMETRY.md.
pub(crate) fn duration(ms: u64) -> &'static str {
    match ms {
        0..1_000 => "<1s",
        1_000..3_000 => "1-3s",
        3_000..10_000 => "3-10s",
        10_000..30_000 => "10-30s",
        30_000..120_000 => "30s-2m",
        _ => "2m+",
    }
}

/// The rank bucket of docs/TELEMETRY.md.
pub(crate) fn rank(n: u64) -> &'static str {
    match n {
        0 | 1 => "1",
        2..=3 => "2-3",
        4..=10 => "4-10",
        _ => "11+",
    }
}

#[cfg(test)]
pub(crate) fn every() -> Vec<Usage> {
    vec![
        Usage::AppOpened,
        Usage::FirstRunCompleted,
        Usage::LaunchSyncCompleted { duration_ms: 0, files: 0, unreadable_files: 0 },
        Usage::SourceLocationChosen { agent: "codex".into(), reset: false },
        Usage::ConversationOpened { agent: "codex".into(), from: UiPage::Home },
        Usage::SearchPerformed { results: 0 },
        Usage::SearchResultOpened { rank: 1 },
        Usage::ArtifactPreviewed { shown: ArtifactShown::Text },
        Usage::ContextCopied { what: CopiedContext::Project },
        Usage::ResumedInAgent { agent: "codex".into(), launched: true },
        Usage::NativeChatTurnFinished {
            agent: "codex".into(),
            outcome: TurnOutcome::Completed,
            duration_ms: Some(0),
        },
        Usage::UpdateInstalled { installed: true },
    ]
}

#[cfg(test)]
mod preview_tests {
    use super::*;

    #[test]
    fn document_previews_report_only_the_catalogued_outcome() {
        let document = ArtifactPreview::Document { text: "private content".into(), truncated: true };
        let event = Usage::ArtifactPreviewed { shown: (&document).into() };
        assert_eq!(json!(event.properties()), json!({ "shown": "document" }));
        let failed = ArtifactPreview::DocumentUnavailable {
            reason: catch_domain::DocumentPreviewFailure::Encrypted,
            size_bytes: 1234,
            modified_at: Some(1700000000000),
        };
        let event = Usage::ArtifactPreviewed { shown: (&failed).into() };
        assert_eq!(json!(event.properties()), json!({ "shown": "unavailable" }));
    }
}
