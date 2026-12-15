//! Commands that change how a project is shown and what it holds (FR-20). Each change is written
//! by the sync thread that holds the writer, and the UI reloads once it is.

use catch_domain::{
    ConversationMatches, ProjectChange, ProjectChanges, ProjectSummary, SessionActivity, SessionSummary,
};
use tauri::State;

use super::{CommandError, read, read_case, write_with_receipt};
use crate::sync::Shared;

/// Makes `changes` to a project in one write and keeps the rest of what the user set.
#[tauri::command]
#[specta::specta]
pub async fn change_project(
    shared: State<'_, Shared>,
    project_id: String,
    changes: Vec<ProjectChange>,
    edit_receipt: Option<String>,
) -> Result<(), CommandError> {
    write_with_receipt(&shared, edit_receipt, move |edit| edit.change_project(&project_id, changes)).await
}

/// The projects the user hid, most recently active first, so they can be shown again.
#[tauri::command]
#[specta::specta]
pub async fn hidden_projects(shared: State<'_, Shared>) -> Result<Vec<ProjectSummary>, CommandError> {
    read_case(&shared, catch_engine::reads::Reads::hidden_projects).await
}

/// Shows `project_id`'s conversations as part of `into` until the merge is undone.
#[tauri::command]
#[specta::specta]
pub async fn merge_project(
    shared: State<'_, Shared>,
    project_id: String,
    into: String,
    edit_receipt: Option<String>,
) -> Result<(), CommandError> {
    write_with_receipt(&shared, edit_receipt, move |edit| edit.merge_project(&project_id, &into)).await
}

/// Lists `project_id` on its own again.
#[tauri::command]
#[specta::specta]
pub async fn unmerge_project(
    shared: State<'_, Shared>,
    project_id: String,
    edit_receipt: Option<String>,
) -> Result<(), CommandError> {
    write_with_receipt(&shared, edit_receipt, move |edit| edit.unmerge_project(&project_id)).await
}

/// What each project's row in settings can undo, in one read for the whole list.
#[tauri::command]
#[specta::specta]
pub async fn project_changes(shared: State<'_, Shared>) -> Result<Vec<ProjectChanges>, CommandError> {
    read_case(&shared, catch_engine::reads::Reads::project_changes).await
}

/// Puts a conversation into `project_id` by hand, or back where Catch groups it for `None`.
#[tauri::command]
#[specta::specta]
pub async fn place_session(
    shared: State<'_, Shared>,
    agent: String,
    session_id: String,
    project_id: Option<String>,
    edit_receipt: Option<String>,
) -> Result<(), CommandError> {
    write_with_receipt(&shared, edit_receipt, move |edit| {
        edit.assign_session(&agent, &session_id, project_id.as_deref())
    })
    .await
}

/// Shows a project's directory in Finder or File Explorer.
#[tauri::command]
#[specta::specta]
pub async fn reveal_project(shared: State<'_, Shared>, project_id: String) -> Result<(), CommandError> {
    let host = shared.host.clone();
    read(&shared, move |reader| catch_engine::open::reveal_project(reader, &host, &project_id)).await
}

/// The conversations in `project_id` the user put there by hand.
#[tauri::command]
#[specta::specta]
pub async fn placed_sessions(
    shared: State<'_, Shared>,
    project_id: String,
) -> Result<Vec<SessionSummary>, CommandError> {
    read_case(&shared, move |reads| reads.placed_sessions(&project_id)).await
}

/// Every conversation whose prompts `query` finds, with how many it finds in each, for the projects
/// page's list. Read while the first import runs, finding nothing says nothing yet, as for search.
#[tauri::command]
#[specta::specta]
pub async fn search_conversations(
    shared: State<'_, Shared>,
    query: String,
) -> Result<Vec<ConversationMatches>, CommandError> {
    read_case(&shared, move |reads| reads.search_conversations(&query)).await
}

/// Activity in the timeline window and project, with bounded context at each edge.
#[tauri::command]
#[specta::specta]
pub async fn session_activity(
    shared: State<'_, Shared>,
    since: f64,
    until: f64,
    project_id: Option<String>,
) -> Result<Vec<SessionActivity>, CommandError> {
    read_case(&shared, move |reads| reads.session_activity(since, until, project_id.as_deref())).await
}
