//! UI commands. Each one runs in a blocking task and forwards to the store or the engine; the
//! writer belongs to the engine's background writer.

use std::path::Path;
use std::sync::Arc;

use catch_domain::{
    AgentInfo, Artifact, Excluded, ProjectOverview, ProjectSummary, SearchResults, SessionPage, SourceHealth,
};
use catch_engine::open::{self, OpenError};
use catch_engine::{Edit, EngineError, health};
use tauri::{AppHandle, State};

use crate::sync::{Shared, SyncState};

pub mod background_archive;
pub mod context;
pub mod folders;
pub mod home;
pub mod projects;
pub mod prompts;
pub mod skills;
pub mod sources;
pub mod telemetry;
pub mod terminal_command;
pub mod updates;

mod error;
pub use error::{CommandError, ShellError};

/// Renderer diagnostics accept fixed codes only, never errors, paths or session content.
#[tauri::command]
#[specta::specta]
pub fn report_ui_health(health: catch_domain::UiHealth, page: Option<catch_domain::UiPage>) {
    catch_engine::runtime_log::report_ui_health(health, page);
}

/// Runs `change` on the engine that holds the writer, on the writer's thread after the sync it may
/// be running, and returns its result once it is written; the UI reloads then. Fails at once,
/// saying why, while the app does not hold the writer.
pub(crate) async fn write<T: Send + 'static>(
    shared: &Shared,
    change: impl FnOnce(&mut Edit<'_>) -> Result<T, EngineError> + Send + 'static,
) -> Result<T, CommandError> {
    write_with_receipt(shared, None, change).await
}

pub(crate) async fn write_with_receipt<T: Send + 'static>(
    shared: &Shared,
    receipt: Option<String>,
    change: impl FnOnce(&mut Edit<'_>) -> Result<T, EngineError> + Send + 'static,
) -> Result<T, CommandError> {
    let written = shared.writer.write_with_receipt(receipt, change)?;
    blocking(move || written.wait()).await
}

mod reads;
pub(crate) use reads::{read, read_case};

#[expect(
    clippy::disallowed_methods,
    reason = "commands forward synchronous core work on Tauri's blocking pool"
)]
pub(crate) async fn blocking<T: Send + 'static, E: Into<CommandError>>(
    work: impl FnOnce() -> Result<T, E> + Send + 'static,
) -> Result<T, CommandError> {
    let task = tauri::async_runtime::spawn_blocking(move || work().map_err(Into::into));
    task.await.map_err(|_| CommandError::from(crate::commands::ShellError::WorkerFailed))?
}

/// The agents this build reads, with the names the UI shows.
#[tauri::command]
#[specta::specta]
#[expect(clippy::needless_pass_by_value, reason = "Tauri hands managed state to commands by value")]
pub fn list_agents(shared: State<'_, Shared>) -> Vec<AgentInfo> {
    shared.agents()
}

/// The artifacts of one project (`""` for unclassified conversations), or of all projects when
/// `None`, newest first (FR-29).
#[tauri::command]
#[specta::specta]
pub async fn list_artifacts(
    shared: State<'_, Shared>,
    project_id: Option<String>,
) -> Result<Vec<Artifact>, CommandError> {
    let shown = Arc::clone(&shared.shown);
    read_case(&shared, move |reads| {
        reads
            .list_artifacts(project_id.as_deref(), |artifacts| shown.record(project_id.as_deref(), artifacts))
    })
    .await
}

/// The visible recorded writes behind a file's artifact preview.
#[tauri::command]
#[specta::specta]
pub async fn artifact_history(
    shared: State<'_, Shared>,
    path: String,
) -> Result<catch_domain::ArtifactHistory, CommandError> {
    read_case(&shared, move |reads| reads.artifact_history(&path)).await
}

/// Masked changes for the visible writes of this artifact.
#[tauri::command]
#[specta::specta]
pub async fn artifact_changes(
    shared: State<'_, Shared>,
    path: String,
) -> Result<Vec<catch_domain::ArtifactChange>, CommandError> {
    read_case(&shared, move |reads| reads.artifact_changes(&path)).await
}

/// Opens a listed artifact, or a file a listed page uses, in its default app (FR-29).
#[tauri::command]
#[specta::specta]
pub async fn open_artifact(shared: State<'_, Shared>, path: String) -> Result<(), CommandError> {
    let (shown, host) = (Arc::clone(&shared.shown), shared.host.clone());
    blocking(move || open::open_artifact(&shown, &host, &path)).await
}

/// Shows a listed artifact, or a file a listed page uses, in Finder or File Explorer (FR-19).
#[tauri::command]
#[specta::specta]
pub async fn reveal_artifact(shared: State<'_, Shared>, path: String) -> Result<(), CommandError> {
    let (shown, host) = (Arc::clone(&shared.shown), shared.host.clone());
    blocking(move || open::reveal_artifact(&shown, &host, &path)).await
}

/// A listed artifact as the projects page shows it in place: text, a picture, or that it can
/// only be opened in its own app.
#[tauri::command]
#[specta::specta]
pub async fn preview_artifact(
    shared: State<'_, Shared>,
    reporting: State<'_, telemetry::Reporting>,
    path: String,
) -> Result<catch_domain::ArtifactPreview, CommandError> {
    let (shown, host) = (Arc::clone(&shared.shown), shared.host.clone());
    let previewed = path.clone();
    let preview = blocking(move || catch_engine::preview::preview_artifact(&shown, &host, &path)).await?;
    reporting.previewed(&previewed, &preview);
    Ok(preview)
}

impl From<OpenError> for CommandError {
    fn from(err: OpenError) -> Self {
        match err {
            OpenError::Store(error) => error.into(),
            OpenError::Missing(path) => CommandError::from(crate::commands::ShellError::FileMissing { path }),
            OpenError::NotAllowed(path) => {
                CommandError::from(crate::commands::ShellError::FileNotAllowed { path })
            }
            OpenError::NotOpenable(path) => {
                CommandError::from(crate::commands::ShellError::NotOpenable { path })
            }
            OpenError::ProjectNotListed(path) => {
                CommandError::from(crate::commands::ShellError::ProjectNotListed { path })
            }
            OpenError::NotListed(path) => {
                CommandError::from(crate::commands::ShellError::FileNotListed { path })
            }
            OpenError::Io { path, detail } => {
                CommandError::from(crate::commands::ShellError::FileIo { path, detail })
            }
            OpenError::LauncherExited { program, status, stderr } => {
                CommandError::from(crate::commands::ShellError::LauncherExited {
                    program: program.into(),
                    status: status.to_string(),
                    stderr: catch_domain::SystemText::verbatim(stderr),
                })
            }
            OpenError::PrivacySettingsUnavailable => {
                CommandError::from(crate::commands::ShellError::PrivacySettingsUnavailable)
            }
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn list_projects(shared: State<'_, Shared>) -> Result<Vec<ProjectSummary>, CommandError> {
    read_case(&shared, catch_engine::reads::Reads::list_projects).await
}

/// The `limit` most recently active sessions of one project (`""` for unclassified ones), or of
/// all projects when `None`, only those of `agent` when given, and the ones the user archived in
/// their agent only with `archived`, with how many there are in all. A list shows more by asking
/// for a larger `limit`, so refreshing it is one read however far the user has paged.
#[tauri::command]
#[specta::specta]
pub async fn list_sessions(
    shared: State<'_, Shared>,
    project_id: Option<String>,
    agent: Option<String>,
    archived: bool,
    limit: u32,
) -> Result<SessionPage, CommandError> {
    read_case(&shared, move |reads| {
        reads.list_sessions(project_id.as_deref(), agent.as_deref(), archived, limit)
    })
    .await
}

/// What the project page shows about a project beyond its list entry: what it is for, when it
/// started and how many artifacts its conversations wrote (FR-14).
#[tauri::command]
#[specta::specta]
pub async fn project_overview(
    shared: State<'_, Shared>,
    project_id: String,
) -> Result<ProjectOverview, CommandError> {
    read_case(&shared, move |reads| reads.project_overview(&project_id)).await
}

/// What `query` finds among the user's words, artifact titles or file names, and project names.
#[tauri::command]
#[specta::specta]
pub async fn search(
    shared: State<'_, Shared>,
    reporting: State<'_, telemetry::Reporting>,
    query: String,
    bodies: Option<bool>,
) -> Result<SearchResults, CommandError> {
    let searched = query.clone();
    let results =
        read_case(&shared, move |reads| reads.search_with_bodies(&query, bodies.unwrap_or(false))).await?;
    reporting.searched(&searched, results.prompts.len() + results.artifacts.len() + results.projects.len());
    Ok(results)
}

/// Search the artifact list before project and kind filters are applied.
#[tauri::command]
#[specta::specta]
pub async fn search_artifacts(
    shared: State<'_, Shared>,
    query: String,
) -> Result<Vec<catch_domain::ArtifactHit>, CommandError> {
    read_case(&shared, move |reads| reads.search_artifacts(&query)).await
}

/// The directories the user excluded, as stored (NFR-09).
#[tauri::command]
#[specta::specta]
pub async fn excluded_dirs(shared: State<'_, Shared>) -> Result<Vec<String>, CommandError> {
    read_case(&shared, catch_engine::reads::Reads::excluded_dirs).await
}

/// How many conversations excluding `dir` would delete now, for the user to confirm first.
#[tauri::command]
#[specta::specta]
pub async fn conversations_under(shared: State<'_, Shared>, dir: String) -> Result<u32, CommandError> {
    read_case(&shared, move |reads| reads.conversations_under(Path::new(&dir))).await
}

/// Whether excluding a directory would also delete damaged databases a restore kept (ADR-0008),
/// which the confirmation says before the user proceeds.
#[tauri::command]
#[specta::specta]
pub async fn damaged_copies_kept(shared: State<'_, Shared>) -> Result<bool, CommandError> {
    let data_dir = shared.data_dir.clone();
    blocking(move || catch_store::damaged_copies_kept(&data_dir)).await
}

/// Excludes `dir`: deletes what Catch holds of the conversations that ran there and keeps none of
/// them again. Returns the directory as stored and how many conversations were deleted.
#[tauri::command]
#[specta::specta]
pub async fn exclude_dir(shared: State<'_, Shared>, dir: String) -> Result<Excluded, CommandError> {
    write(&shared, move |edit| edit.exclude_dir(Path::new(&dir))).await
}

/// Keeps `dir`'s conversations again; the sync that follows reads their files anew.
#[tauri::command]
#[specta::specta]
pub async fn include_dir(shared: State<'_, Shared>, dir: String) -> Result<(), CommandError> {
    write(&shared, move |edit| edit.include_dir(Path::new(&dir))).await
}

/// Each agent's sources: what was read, what could not be and when all was last read (FR-07, FR-08).
#[tauri::command]
#[specta::specta]
pub async fn source_health(shared: State<'_, Shared>) -> Result<Vec<SourceHealth>, CommandError> {
    let agents = shared.agents();
    read_case(&shared, move |reads| reads.source_health(&agents)).await
}

/// Text the user copies into a bug report; it holds no conversation content. It is written even
/// when the stored data cannot be read, and then says why.
#[tauri::command]
#[specta::specta]
pub async fn diagnostics(app: AppHandle, shared: State<'_, Shared>) -> Result<String, CommandError> {
    let version = app.package_info().version.to_string();
    let (agents, runs) = (shared.agents(), shared.writer.runs());
    let (data_dir, writer) = (shared.data_dir.clone(), Arc::clone(&shared.writer));
    let at = catch_domain::clock::now();
    // Through the writer's read, which reports damage the read finds, unless a recovery from
    // backups completed while it ran and replaced what it saw.
    blocking(move || {
        let sources = writer.read(|reader| health::sources(reader, &agents, &runs));
        Ok::<_, CommandError>(health::diagnostics(
            sources.as_deref(),
            &agents,
            &runs,
            &version,
            &data_dir,
            at,
        ))
    })
    .await
}

#[tauri::command]
#[specta::specta]
#[expect(clippy::needless_pass_by_value, reason = "Tauri hands managed state to commands by value")]
pub fn sync_state(shared: State<'_, Shared>) -> SyncState {
    shared.writer.state()
}

/// The step sync has been stuck on for long, while it is.
#[tauri::command]
#[specta::specta]
#[expect(clippy::needless_pass_by_value, reason = "Tauri hands managed state to commands by value")]
pub fn sync_stall(shared: State<'_, Shared>) -> Option<catch_domain::SyncStall> {
    shared.writer.stall()
}

/// Why changes to the agents' files are only found by the periodic sync, while they are.
#[tauri::command]
#[specta::specta]
#[expect(clippy::needless_pass_by_value, reason = "Tauri hands managed state to commands by value")]
pub fn watch_problem(shared: State<'_, Shared>) -> Option<catch_domain::WatchProblem> {
    shared.writer.watch_problem()
}

/// Wake the sync thread so it can retry using the same writer.
#[tauri::command]
#[specta::specta]
#[expect(clippy::needless_pass_by_value, reason = "Tauri hands managed state to commands by value")]
pub fn retry_sync(shared: State<'_, Shared>) {
    shared.writer.request_retry();
}

/// Recover the damaged archive or settings as the failure offered (ADR-0008): repair it from the
/// backups or go back to one. The sync thread recovers it, then opens the data again; the UI follows
/// its state.
#[tauri::command]
#[specta::specta]
#[expect(clippy::needless_pass_by_value, reason = "Tauri hands managed state to commands by value")]
pub fn recover_from_backups(shared: State<'_, Shared>) -> Result<(), CommandError> {
    Ok(shared.writer.request_backup_recovery()?)
}
