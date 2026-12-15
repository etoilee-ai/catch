//! What the home page and the first-run screen read, leaving the first-run screen, and what the user
//! does about 要处理 (ADR-0007).

use std::sync::Arc;

use catch_chat::Chats;
use catch_domain::{AttentionItem, ProjectActivity, ProjectPurpose};
use tauri::State;

use super::{CommandError, read_case, write};
use crate::sync::Shared;

/// Per project and agent, how many conversations it holds and how many had messages in each span
/// that starts at one of `starts` and ends at the next, the last at `end`. The UI picks the
/// boundaries, so days, weeks and months follow the user's calendar and time zone.
#[tauri::command]
#[specta::specta]
pub async fn project_activity(
    shared: State<'_, Shared>,
    starts: Vec<f64>,
    end: f64,
) -> Result<Vec<ProjectActivity>, CommandError> {
    read_case(&shared, move |reads| reads.project_activity(starts, end)).await
}

/// What each of `project_ids` is for, in order, as each project's page says it.
#[tauri::command]
#[specta::specta]
pub async fn project_purposes(
    shared: State<'_, Shared>,
    project_ids: Vec<String>,
) -> Result<Vec<Option<ProjectPurpose>>, CommandError> {
    read_case(&shared, move |reads| reads.project_purposes(&project_ids)).await
}

/// Whether the user already entered Catch from the first-run screen. Before the first sync there
/// is no stored data at all, which means they have not.
#[tauri::command]
#[specta::specta]
pub async fn first_run_done(shared: State<'_, Shared>) -> Result<bool, CommandError> {
    read_case(&shared, catch_engine::reads::Reads::first_run_done).await
}

/// The user entered Catch from the first-run screen; it opens on the home page from now on.
#[tauri::command]
#[specta::specta]
pub async fn finish_first_run(
    shared: State<'_, Shared>,
    reporting: State<'_, super::telemetry::Reporting>,
) -> Result<(), CommandError> {
    #[expect(clippy::redundant_closure_for_method_calls, reason = "the callback accepts any Edit lifetime")]
    let written = write(&shared, |edit| edit.finish_first_run()).await;
    written?;
    reporting.record(catch_telemetry::Usage::FirstRunCompleted);
    Ok(())
}

/// The conversations Catch ran that need the user, most urgent first.
#[tauri::command]
#[specta::specta]
pub async fn attention_list(
    shared: State<'_, Shared>,
    chats: State<'_, Arc<Chats>>,
) -> Result<Vec<AttentionItem>, CommandError> {
    let live = chats.list();
    let seen = chats.seen_runs();
    read_case(&shared, move |reads| reads.attention_list(&live, &seen)).await
}

/// The user has the conversation open in Catch, so what its last turn did is seen.
#[tauri::command]
#[specta::specta]
pub async fn view_chat(
    shared: State<'_, Shared>,
    agent: String,
    session_id: String,
) -> Result<(), CommandError> {
    write(&shared, move |edit| edit.view_chat(&agent, &session_id)).await
}

/// The user ignored the conversation in 要处理 until Catch runs another turn in it.
#[tauri::command]
#[specta::specta]
pub async fn ignore_chat(
    shared: State<'_, Shared>,
    agent: String,
    session_id: String,
) -> Result<(), CommandError> {
    write(&shared, move |edit| edit.ignore_chat(&agent, &session_id)).await
}
