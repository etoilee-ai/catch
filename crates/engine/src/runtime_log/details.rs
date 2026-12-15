//! What an error carries besides its code, to locate it without saying anything about the user:
//! a label made from a typed error, an agent id, a step of the writer, a UI page and a panic site in
//! this repository.
//! Every value is made here or passes [`Details::set`]'s check, so free text never gets in.

use catch_domain::{SyncStage, UiPage};
use catch_store::StoreError;

use crate::{EngineError, ReadFailure};

#[derive(Clone, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub struct Details {
    cause: Option<String>,
    agent: Option<String>,
    stage: Option<String>,
    page: Option<String>,
    panic_at: Option<String>,
    timing: Option<String>,
}

/// The cause of a backup skipped for want of room, in the log and in the diagnostics text.
pub(crate) const LOW_DISK_SPACE: &str = "low_disk_space";

/// The keys in the order a log line writes them.
pub(super) const KEYS: [&str; 6] = ["cause", "agent", "stage", "page", "panic_at", "timing"];

impl Details {
    /// Why a sync or a store operation failed, as a fixed label such as `damaged`,
    /// `sqlite_disk_full` or `io_permission_denied`.
    pub fn cause(error: &EngineError) -> Self {
        Self { cause: Some(engine_cause(error)), ..Self::default() }
    }

    pub fn store_cause(error: &StoreError) -> Self {
        Self { cause: Some(error.label()), ..Self::default() }
    }

    /// A backup that was due waited because the data's volume lacked the room for it.
    pub fn low_disk_space() -> Self {
        Self { cause: Some(LOW_DISK_SPACE.to_owned()), ..Self::default() }
    }

    /// Which agent's sources could not be read (`several` when more than one) and how.
    pub fn read_failures(failures: &[ReadFailure]) -> Self {
        let mut agents = failures.iter().map(|failure| failure.agent.as_str());
        let first = agents.next();
        let agent = match first {
            Some(agent) if agents.all(|other| other == agent) => agent.to_owned(),
            Some(_) => "several".to_owned(),
            None => return Self::default(),
        };
        let cause = if failures.iter().all(ReadFailure::isolated) {
            "quarantined"
        } else if failures.iter().any(|failure| failure.permission_denied) {
            "permission_denied"
        } else {
            "unreadable"
        };
        let mut details = Self::default();
        details.set("agent", &agent);
        details.cause = Some(cause.to_owned());
        details
    }

    /// The step of the writer that has run for long, and the agent whose files it works on.
    pub fn stalled(stage: SyncStage, agent: Option<&str>) -> Self {
        let mut details = Self { stage: Some(stage_label(stage).to_owned()), ..Self::default() };
        if let Some(agent) = agent {
            details.set("agent", agent);
        }
        details
    }

    /// Where a sync's time went: milliseconds per stage, as `read:61000,index:900000`.
    pub(crate) fn timing(spent: &[(SyncStage, std::time::Duration)]) -> Self {
        let timing = spent
            .iter()
            .map(|(stage, time)| format!("{}:{}", stage_label(*stage), time.as_millis()))
            .collect::<Vec<_>>()
            .join(",");
        let mut details = Self::default();
        details.set("timing", &timing);
        details
    }

    /// What a process was working on when it ended (`source`, `archive` or `document`) and the
    /// agent whose file it was.
    pub(crate) fn interrupted(work: &str, agent: Option<&str>) -> Self {
        let mut details = Self::default();
        details.set("cause", work);
        if let Some(agent) = agent {
            details.set("agent", agent);
        }
        details
    }

    pub fn page(page: UiPage) -> Self {
        let page = match page {
            UiPage::Home => "home",
            UiPage::Projects => "projects",
            UiPage::Artifacts => "artifacts",
            UiPage::Prompts => "prompts",
            UiPage::Search => "search",
            UiPage::Settings => "settings",
        };
        Self { page: Some(page.to_owned()), ..Self::default() }
    }

    /// Where a panic happened: a file of this repository and its line, or `external` for a
    /// dependency or the standard library, whose paths name the build machine.
    pub(super) fn panic_site(file: &str, line: u32) -> Self {
        let file = file.replace('\\', "/");
        let site = format!("{file}:{line}");
        let at = if ["crates/", "apps/", "xtask/"].iter().any(|root| file.starts_with(root)) && is_site(&site)
        {
            site
        } else {
            "external".to_owned()
        };
        Self { panic_at: Some(at), ..Self::default() }
    }

    /// Keeps a value only when it has the shape its key allows; anything else is dropped.
    pub(super) fn set(&mut self, key: &str, value: &str) -> bool {
        let slot = match key {
            "cause" => &mut self.cause,
            "agent" => &mut self.agent,
            "stage" => &mut self.stage,
            "page" => &mut self.page,
            "panic_at" => &mut self.panic_at,
            "timing" => &mut self.timing,
            _ => return false,
        };
        let valid = match key {
            "panic_at" => value == "external" || is_site(value),
            "timing" => is_timing(value),
            _ => is_label(value),
        };
        if valid {
            *slot = Some(value.to_owned());
        }
        valid
    }

    pub(super) fn get(&self, key: &str) -> Option<&str> {
        match key {
            "cause" => self.cause.as_deref(),
            "agent" => self.agent.as_deref(),
            "stage" => self.stage.as_deref(),
            "page" => self.page.as_deref(),
            "panic_at" => self.panic_at.as_deref(),
            "timing" => self.timing.as_deref(),
            _ => None,
        }
    }

    /// The present details as key and value, in [`KEYS`] order.
    pub(super) fn pairs(&self) -> Vec<(&'static str, &str)> {
        KEYS.iter().filter_map(|key| self.get(key).map(|value| (*key, value))).collect()
    }
}

fn engine_cause(error: &EngineError) -> String {
    match error {
        EngineError::Store(error) => error.label(),
        EngineError::UnknownSession { .. } => "unknown_session".into(),
        EngineError::NotAProject => "not_a_project".into(),
        EngineError::MergeIntoItself => "merge_into_itself".into(),
        EngineError::SourceDirectory(_) => "source_directory".into(),
        EngineError::SourceFault(_) => "source_fault".into(),
    }
}

fn stage_label(stage: SyncStage) -> &'static str {
    match stage {
        SyncStage::Open => "open",
        SyncStage::Discover => "discover",
        SyncStage::Read => "read",
        SyncStage::Index => "index",
        SyncStage::Group => "group",
        SyncStage::Documents => "documents",
        SyncStage::Backup => "backup",
        SyncStage::Edits => "edits",
    }
}

/// Labels and whole numbers only, as [`Details::timing`] makes them from stages.
fn is_timing(value: &str) -> bool {
    (1..=200).contains(&value.len())
        && value.split(',').all(|part| {
            part.split_once(':').is_some_and(|(stage, millis)| {
                is_label(stage) && !millis.is_empty() && millis.bytes().all(|byte| byte.is_ascii_digit())
            })
        })
}

fn is_label(value: &str) -> bool {
    (1..=48).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_' || byte == b'-')
}

fn is_site(value: &str) -> bool {
    let Some((file, line)) = value.rsplit_once(':') else { return false };
    value.len() <= 160
        && !file.contains("..")
        && ["crates/", "apps/", "xtask/"].iter().any(|root| file.starts_with(root))
        && file.ends_with(".rs")
        && file.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.' | b'/'))
        && !line.is_empty()
        && line.bytes().all(|byte| byte.is_ascii_digit())
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use catch_domain::AgentId;

    use super::*;

    fn failure(agent: &str, quarantined: bool, permission_denied: bool) -> ReadFailure {
        ReadFailure {
            agent: AgentId(agent.into()),
            logical_path: PathBuf::from("/home/u/.codex/sessions/secret-project.jsonl"),
            path: PathBuf::from("/home/u/.codex/sessions/secret-project.jsonl"),
            problem: if quarantined {
                catch_domain::ReadProblem::Isolated { reason: catch_domain::QuarantineReason::ParserPanic }
            } else {
                catch_domain::ReadProblem::System {
                    detail: catch_domain::SystemText::verbatim(
                        "Permission denied (os error 13) /home/u/secret",
                    ),
                }
            },
            permission_denied,
        }
    }

    #[test]
    fn a_panic_site_is_kept_only_inside_this_repository() {
        let site = |file, line| Details::panic_site(file, line).get("panic_at").map(str::to_owned);
        assert_eq!(site("crates/engine/src/lib.rs", 12).as_deref(), Some("crates/engine/src/lib.rs:12"));
        assert_eq!(
            site("apps\\desktop\\src-tauri\\src\\sync.rs", 7).as_deref(),
            Some("apps/desktop/src-tauri/src/sync.rs:7")
        );
        for outside in [
            "/Users/someone/.cargo/registry/src/index/serde-1.0.0/src/de.rs",
            "/rustc/2d81/library/core/src/option.rs",
            "crates/../../Users/someone/notes.rs",
        ] {
            assert_eq!(site(outside, 3).as_deref(), Some("external"), "{outside}");
        }
    }

    #[test]
    fn read_failures_name_the_agent_and_how_never_the_path_or_reason() {
        let one = Details::read_failures(&[failure("codex", false, true), failure("codex", true, false)]);
        assert_eq!(one.pairs(), [("cause", "permission_denied"), ("agent", "codex")]);
        let several =
            Details::read_failures(&[failure("codex", true, false), failure("claude-code", true, false)]);
        assert_eq!(several.pairs(), [("cause", "quarantined"), ("agent", "several")]);
        assert!(Details::read_failures(&[]).pairs().is_empty());
    }

    #[test]
    fn a_cause_is_the_label_of_the_typed_error() {
        let disk = StoreError::Io(std::io::Error::from(std::io::ErrorKind::PermissionDenied));
        assert_eq!(Details::store_cause(&disk).pairs(), [("cause", "io_permission_denied")]);
        let blocked = EngineError::Store(StoreError::RecoveryBlocked(Box::new(StoreError::RestartRequired)));
        assert_eq!(Details::cause(&blocked).pairs(), [("cause", "recovery_blocked_restart_required")]);
        assert_eq!(
            Details::cause(&EngineError::SourceDirectory(catch_domain::SourceDirectoryIssue::Unreadable {
                path: "/home/u/x".into(),
                detail: catch_domain::SystemText::verbatim("permission denied")
            }))
            .pairs(),
            [("cause", "source_directory")]
        );
    }

    #[test]
    fn free_text_never_becomes_a_detail() {
        let mut details = Details::default();
        assert!(!details.set("cause", "/home/u/secret prompt"));
        assert!(!details.set("agent", "Codex Agent"));
        assert!(!details.set("panic_at", "/Users/u/project/src/main.rs:3"));
        assert!(!details.set("message", "anything"));
        assert!(details.pairs().is_empty());
    }
}
