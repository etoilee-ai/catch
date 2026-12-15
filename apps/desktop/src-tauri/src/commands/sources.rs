//! Source discovery and the local configuration that feeds the writer's thread.

use std::collections::BTreeMap;

use catch_domain::SourceLocation;
use tauri::State;

use catch_telemetry::Usage;

use super::telemetry::Reporting;
use super::{CommandError, read_case, write};
use crate::sync::Shared;

#[tauri::command]
#[specta::specta]
pub async fn source_locations(shared: State<'_, Shared>) -> Result<Vec<SourceLocation>, CommandError> {
    read_case(&shared, |reads| Ok(reads.source_locations())).await
}

#[tauri::command]
#[specta::specta]
pub async fn source_directories(shared: State<'_, Shared>) -> Result<BTreeMap<String, String>, CommandError> {
    read_case(&shared, catch_engine::reads::Reads::source_directories).await
}

#[tauri::command]
#[specta::specta]
pub async fn set_source_directory(
    shared: State<'_, Shared>,
    reporting: State<'_, Reporting>,
    agent: String,
    directory: Option<String>,
) -> Result<(), CommandError> {
    let host = shared.host.clone();
    let chosen = Usage::SourceLocationChosen { agent: agent.clone(), reset: directory.is_none() };
    write(&shared, move |edit| {
        let dirs = directory.iter().map(|path| (agent.clone(), path.clone())).collect();
        let configured = catch_registry::configured_host(&host, &dirs);
        let adapter = catch_registry::adapters(&configured)
            .into_iter()
            .find(|adapter| adapter.id.as_str() == agent)
            .ok_or(catch_domain::SourceDirectoryIssue::UnsupportedAgent)?;
        edit.set_source_directory(&agent, directory.as_deref(), &adapter)
    })
    .await?;
    reporting.record(chosen);
    Ok(())
}

#[tauri::command]
#[specta::specta]
#[expect(clippy::needless_pass_by_value, reason = "Tauri hands managed state to commands by value")]
pub fn rescan_sources(shared: State<'_, Shared>) {
    shared.writer.request_rescan();
}
