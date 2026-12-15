//! Commands that write Markdown for the user to paste into another agent, secrets masked
//! (FR-18, FR-30).

use catch_domain::{ContextText, Language};
use tauri::State;

use super::{CommandError, read_case};
use crate::sync::Shared;

/// One conversation as Markdown for another agent, secrets masked (FR-18).
#[tauri::command]
#[specta::specta]
pub async fn session_context(
    shared: State<'_, Shared>,
    agent: String,
    session_id: String,
    language: Language,
) -> Result<ContextText, CommandError> {
    let agents = shared.agents();
    read_case(&shared, move |reads| reads.session_context(&agents, &agent, &session_id, language)).await
}

/// The conversations active since `since`, the start of the user's day in their time zone, as
/// Markdown with secrets masked (FR-30).
#[tauri::command]
#[specta::specta]
pub async fn today_conversations(
    shared: State<'_, Shared>,
    since: f64,
    language: Language,
) -> Result<ContextText, CommandError> {
    let agents = shared.agents();
    read_case(&shared, move |reads| reads.today_conversations(&agents, since, language)).await
}

/// A project as Markdown for another agent, secrets masked (FR-18, project level).
#[tauri::command]
#[specta::specta]
pub async fn project_context(
    shared: State<'_, Shared>,
    project_id: String,
    language: Language,
) -> Result<ContextText, CommandError> {
    let agents = shared.agents();
    read_case(&shared, move |reads| reads.project_context(&agents, &project_id, language)).await
}

#[tauri::command]
#[specta::specta]
pub async fn markdown_generation(
    shared: State<'_, Shared>,
) -> Result<catch_domain::MarkdownGeneration, CommandError> {
    read_case(&shared, catch_engine::reads::Reads::markdown_generation).await
}

#[tauri::command]
#[specta::specta]
pub async fn set_markdown_generation(shared: State<'_, Shared>, enabled: bool) -> Result<(), CommandError> {
    super::write(&shared, move |edit| edit.set_markdown_generation(enabled)).await
}

/// Returns the active snapshot library location. An unconfigured profile has no library.
#[tauri::command]
#[specta::specta]
pub async fn markdown_library(shared: State<'_, Shared>) -> Result<Option<String>, CommandError> {
    read_case(&shared, catch_engine::reads::Reads::markdown_library).await
}

#[tauri::command]
#[specta::specta]
pub async fn open_markdown(
    shared: State<'_, Shared>,
    project_id: Option<String>,
    agent: Option<String>,
    session_id: Option<String>,
) -> Result<(), CommandError> {
    let data = shared.data_dir.clone();
    super::blocking(move || {
        catch_engine::markdown_library::open(
            &data,
            project_id.as_deref(),
            agent.as_deref(),
            session_id.as_deref(),
        )
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn move_markdown_library(
    shared: State<'_, Shared>,
    parent: String,
) -> Result<String, CommandError> {
    super::write(&shared, move |edit| edit.move_markdown_library(std::path::Path::new(&parent))).await
}

#[tauri::command]
#[specta::specta]
pub async fn library_conversation(
    shared: State<'_, Shared>,
    agent: String,
    session_id: String,
) -> Result<(String, String), CommandError> {
    read_case(&shared, move |reads| reads.library_conversation(&agent, &session_id)).await
}

#[tauri::command]
#[specta::specta]
pub async fn library_folders(
    shared: State<'_, Shared>,
    project: Option<String>,
) -> Result<catch_domain::LibraryFolders, CommandError> {
    read_case(&shared, move |reads| reads.library_folders(project.as_deref())).await
}

#[tauri::command]
#[specta::specta]
pub async fn library_documents(
    shared: State<'_, Shared>,
    folder: String,
) -> Result<Vec<String>, CommandError> {
    read_case(&shared, move |reads| reads.library_documents(&folder)).await
}

#[tauri::command]
#[specta::specta]
pub async fn library_today(
    shared: State<'_, Shared>,
    since: f64,
) -> Result<Vec<(String, Vec<String>)>, CommandError> {
    read_case(&shared, move |reads| reads.library_today(since)).await
}

#[tauri::command]
#[specta::specta]
pub async fn library_body(shared: State<'_, Shared>, relative: String) -> Result<String, CommandError> {
    read_case(&shared, move |reads| reads.library_body(&relative)).await
}

#[tauri::command]
#[specta::specta]
pub async fn launch_library_document(
    shared: State<'_, Shared>,
    relative: String,
    reveal: bool,
) -> Result<(), CommandError> {
    let data = shared.data_dir.clone();
    super::blocking(move || {
        catch_engine::markdown_library::browser::launch_document(&data, &relative, reveal)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn local_data(
    shared: State<'_, Shared>,
    preview: catch_domain::DataPreview,
    dir: Option<String>,
) -> Result<catch_domain::LocalData, CommandError> {
    read_case(&shared, move |reads| reads.local_data(preview, dir.as_deref())).await
}
#[tauri::command]
#[specta::specta]
pub async fn clean_data(
    shared: State<'_, Shared>,
    all: bool,
    confirmation: String,
) -> Result<(), CommandError> {
    super::write(&shared, move |edit| edit.clean_data(all, &confirmation)).await
}
#[tauri::command]
#[specta::specta]
pub async fn resume_collection(shared: State<'_, Shared>) -> Result<(), CommandError> {
    super::write(&shared, |edit| {
        edit.resume_collection()?;
        Ok(())
    })
    .await
}
#[tauri::command]
#[specta::specta]
pub async fn open_data_folder(
    shared: State<'_, Shared>,
    folder: catch_domain::DataFolder,
) -> Result<(), CommandError> {
    let data = shared.data_dir.clone();
    super::blocking(move || catch_engine::markdown_library::cleanup::open_folder(&data, &folder)).await
}
