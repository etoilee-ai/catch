//! Background sync. The desktop app is the writer while it runs (ADR-0001 §8): the engine's
//! background writer takes the writer lock, syncs and writes the user's changes. The shell hands it
//! the registry's adapters for the source directories the user saved, and tells the UI when what it
//! shows changed.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;

use catch_chat::Chats;
use catch_domain::{AgentInfo, Changes, HostEnv};
use catch_engine::SyncReport;
use catch_engine::open::Shown;
use catch_engine::search::Search;
use catch_engine::writer::{BackgroundWriter, Shell};
use catch_source::SourceAdapter;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_specta::Event;

mod attention;
pub use attention::record_chat_run;
pub use catch_domain::SyncState;
pub use catch_engine::writer::Wakes;

/// Tells the UI what changed of what it shows; it reloads what that can affect.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(transparent)]
#[tauri_specta(event_name = "data-changed")]
pub struct DataChangedEvent(pub catch_domain::DataChanged);

pub struct Shared {
    pub history_cache: Arc<catch_engine::history::HistoryCache>,
    pub data_dir: PathBuf,
    pub host: HostEnv,
    /// What the artifacts list has shown, the only files the UI may open or show (FR-29).
    pub shown: Arc<Shown>,
    /// Shared with the blocking tasks that commands run.
    pub writer: Arc<BackgroundWriter>,
    pub reads: Arc<catch_engine::reads::ReadContext>,
}

impl Shared {
    pub fn new(data_dir: PathBuf, adapters: Arc<[SourceAdapter]>, host: HostEnv) -> (Self, Wakes) {
        let instruction_files = catch_source::instruction_files(&adapters);
        let (writer, wakes) = BackgroundWriter::new(data_dir.clone(), host.clone(), adapters);
        let search = Arc::new(Search::new(instruction_files.clone()));
        let writer = Arc::new(writer.with_default_markdown_library());
        let history_cache = Arc::default();
        let reads = Arc::new(catch_engine::reads::ReadContext::new(
            Arc::clone(&writer),
            host.clone(),
            search,
            instruction_files.into(),
            Arc::clone(&history_cache),
        ));
        let shared = Self { history_cache, data_dir, host, shown: Arc::default(), writer, reads };
        (shared, wakes)
    }

    /// What the app shows about each built-in agent.
    pub fn agents(&self) -> Vec<AgentInfo> {
        self.writer.adapters().iter().map(SourceAdapter::info).collect()
    }

    pub fn request_shutdown(&self) -> Arc<catch_domain::shutdown::Shutdown> {
        self.writer.request_shutdown()
    }
}

pub fn start(app: &AppHandle, wakes: Wakes) {
    let shared = app.state::<Shared>();
    let desktop = Desktop { host: shared.host.clone(), app: app.clone() };
    shared.writer.start(wakes, desktop);
}

/// The writer's view of the desktop app.
struct Desktop {
    app: AppHandle,
    host: HostEnv,
}

impl Shell for Desktop {
    fn configure(&self, directories: &BTreeMap<String, String>) -> Arc<[SourceAdapter]> {
        let chats = self.app.state::<Arc<Chats>>();
        configure_sources(&self.host, directories, |host, _| chats.set_source_host(host))
    }

    fn skill_host(&self, directories: &BTreeMap<String, String>) -> Option<HostEnv> {
        Some(catch_registry::configured_host(&self.host, directories))
    }

    fn changed(&self, changes: Changes) {
        self.edits_changed(changes, Vec::new());
    }

    fn edits_changed(&self, changes: Changes, receipts: Vec<String>) {
        // A UI that is not listening yet reads the state when it loads.
        let _ = DataChangedEvent(catch_domain::DataChanged { changes, receipts }).emit(&self.app);
    }

    fn synced(&self, report: &SyncReport) {
        self.app.state::<crate::commands::telemetry::Reporting>().synced(report);
    }
}

/// Applies the same saved configuration to browsing and syncing, which use the adapters returned,
/// and to whatever else `follow` hands it, such as new chat processes.
fn configure_sources(
    host: &HostEnv,
    directories: &BTreeMap<String, String>,
    follow: impl FnOnce(HostEnv, &[SourceAdapter]),
) -> Arc<[SourceAdapter]> {
    let (configured, adapters) = catch_registry::configured_adapters(host, directories);
    follow(configured, &adapters);
    adapters.into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saved_sources_configure_browsing_syncing_and_chat_alike() {
        let custom = PathBuf::from("/elsewhere/codex");
        let path = custom.to_str().unwrap();
        let saved = BTreeMap::from([("codex".to_owned(), path.to_owned())]);
        let mut chat_host = None;
        let adapters = configure_sources(&HostEnv::default(), &saved, |host, _| chat_host = Some(host));
        assert_eq!(chat_host.unwrap().var("CODEX_HOME"), Some(path));
        let codex = adapters.iter().find(|adapter| adapter.id.as_str() == "codex").unwrap();
        assert_eq!(codex.reader.watch_roots(), [custom.join("sessions"), custom.join("archived_sessions")]);
    }
}
