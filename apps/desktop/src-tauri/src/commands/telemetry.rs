//! Anonymous reports (ADR-0009): the settings for them, the usage the UI reports, and the usage
//! the shell's own commands record. A build that never reports has no switches to show, and
//! settings says so instead of offering ones that change nothing.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use catch_domain::{Language, TelemetrySettings, TelemetryStream, UiUsage};
use catch_engine::SyncReport;
use catch_telemetry::{Telemetry, Usage};
use tauri::State;

use super::{CommandError, blocking};
use crate::sync::Shared;

/// This app's telemetry, or none in a build or environment that never reports.
pub struct Reporting {
    telemetry: Option<Telemetry>,
    launched: Instant,
    launch_synced: AtomicBool,
    /// Hashes of the last search and preview counted, never their text: a sync reloads the
    /// open view, and that reload is not the user searching or previewing again.
    last_search: Mutex<Option<u64>>,
    last_preview: Mutex<Option<u64>>,
}

impl Reporting {
    pub fn new(telemetry: Option<Telemetry>) -> Self {
        Self {
            telemetry,
            launched: Instant::now(),
            launch_synced: AtomicBool::new(false),
            last_search: Mutex::new(None),
            last_preview: Mutex::new(None),
        }
    }

    /// Records `search_performed` unless it repeats the last search counted.
    pub fn searched(&self, query: &str, results: usize) {
        if changed(&self.last_search, query) {
            self.record(Usage::SearchPerformed { results: results as u64 });
        }
    }

    /// Records `artifact_previewed` unless it repeats the last file counted.
    pub fn previewed(&self, path: &str, preview: &catch_domain::ArtifactPreview) {
        if changed(&self.last_preview, path) {
            self.record(Usage::ArtifactPreviewed { shown: preview.into() });
        }
    }

    /// Records on a blocking worker: recording reads and appends files, and a caller such as
    /// the chat run observer must not block while it holds the chat's state lock.
    #[expect(
        clippy::disallowed_methods,
        reason = "telemetry forwards work while the caller may hold the chat lock"
    )]
    pub fn record(&self, usage: Usage) {
        if let Some(telemetry) = self.telemetry.clone() {
            tauri::async_runtime::spawn_blocking(move || telemetry.record_usage(&usage));
        }
    }

    pub fn telemetry(&self) -> Option<&Telemetry> {
        self.telemetry.as_ref()
    }

    /// Records `launch_sync_completed` for the first successful sync of this launch only.
    pub fn synced(&self, report: &SyncReport) {
        if self.launch_synced.swap(true, Ordering::Relaxed) {
            return;
        }
        self.record(Usage::LaunchSyncCompleted {
            duration_ms: u64::try_from(self.launched.elapsed().as_millis()).unwrap_or(u64::MAX),
            files: u64::from(report.files_seen),
            unreadable_files: report.failures.len() as u64,
        });
    }
}

/// Whether `key` differs from the one `last` holds, which it then becomes.
fn changed(last: &Mutex<Option<u64>>, key: &str) -> bool {
    let mut hasher = DefaultHasher::new();
    key.hash(&mut hasher);
    let hash = hasher.finish();
    let Ok(mut last) = last.lock() else { return false };
    last.replace(hash) != Some(hash)
}

#[tauri::command]
#[specta::specta]
pub async fn telemetry_settings(
    reporting: State<'_, Reporting>,
) -> Result<Option<TelemetrySettings>, CommandError> {
    let telemetry = reporting.telemetry.clone();
    blocking(move || {
        telemetry.map(|telemetry| telemetry.settings()).transpose().map_err(|err| preference_error(&err))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn set_telemetry(
    reporting: State<'_, Reporting>,
    stream: TelemetryStream,
    on: bool,
) -> Result<Option<TelemetrySettings>, CommandError> {
    let telemetry = reporting.telemetry.clone();
    blocking(move || {
        telemetry.map(|telemetry| telemetry.set(stream, on)).transpose().map_err(|err| preference_error(&err))
    })
    .await
}

fn preference_error(err: &std::io::Error) -> CommandError {
    CommandError::from(crate::commands::ShellError::Failed { message: err.into(), retryable: true })
}

/// Usage the UI saw. An agent the shell does not know is recorded as `other`. It resolves once the
/// report is written, so the UI can wait for it before the updater may exit Catch.
#[tauri::command]
#[specta::specta]
pub async fn track(
    reporting: State<'_, Reporting>,
    shared: State<'_, Shared>,
    event: UiUsage,
) -> Result<(), CommandError> {
    let Some(telemetry) = reporting.telemetry().cloned() else { return Ok(()) };
    let known = |agent: String| {
        if shared.agents().iter().any(|known| known.id.as_str() == agent) { agent } else { "other".into() }
    };
    let event = match event {
        UiUsage::ConversationOpened { agent, from } => {
            UiUsage::ConversationOpened { agent: known(agent), from }
        }
        other => other,
    };
    blocking(move || {
        match event {
            UiUsage::ConversationOpened { agent, from } => {
                telemetry.record_usage(&Usage::ConversationOpened { agent, from });
            }
            UiUsage::SearchResultOpened { rank } => {
                telemetry.record_usage(&Usage::SearchResultOpened { rank: u64::from(rank) });
            }
            UiUsage::ContextCopied { what } => telemetry.record_usage(&Usage::ContextCopied { what }),
            UiUsage::UpdateStarting => telemetry.update_starting(),
            UiUsage::UpdateFailed => telemetry.update_failed(),
        }
        Ok::<_, CommandError>(())
    })
    .await
}

/// The language the UI shows, sent with later reports.
#[tauri::command]
#[specta::specta]
#[expect(clippy::needless_pass_by_value, reason = "Tauri hands managed state to commands by value")]
pub fn report_ui_language(reporting: State<'_, Reporting>, language: Language) {
    if let Some(telemetry) = reporting.telemetry() {
        telemetry.set_ui_language(language);
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::changed;

    #[test]
    fn a_reload_of_the_same_search_is_not_another_search() {
        let last = Mutex::new(None);
        assert!(changed(&last, "safari"));
        assert!(!changed(&last, "safari"), "a sync reloading the open results");
        assert!(changed(&last, "billing"));
        assert!(changed(&last, "safari"), "the user searching it again after another");
    }
}
