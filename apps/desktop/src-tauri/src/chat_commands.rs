//! Native-chat IPC forwards to catch-chat, and history to the engine; it never joins the
//! synchronous writer queue.
#![allow(clippy::needless_pass_by_value, reason = "Tauri supplies managed state by value")]

use std::sync::Arc;

use catch_chat::Chats;
use catch_domain::{ChatCapability, ChatHistoryResponse, ChatSnapshot, ChatSteerOutcome, ContextText};
use catch_engine::open;
use tauri::State;

use crate::commands::{CommandError, blocking, read, read_case};
use crate::sync::Shared;

#[derive(Debug, Clone, serde::Serialize, specta::Type, tauri_specta::Event)]
pub struct ChatChanged;

#[tauri::command]
#[specta::specta]
pub async fn chat_cli_auth_status(
    shared: State<'_, Shared>,
    chats: State<'_, Arc<Chats>>,
    agent: String,
) -> Result<catch_domain::CliInstallResult, CommandError> {
    let chats = chats.inner().clone();
    let adapters = shared.writer.adapters();
    blocking(move || chats.cli_auth_status(&adapters, &agent)).await
}

#[tauri::command]
#[specta::specta]
pub async fn chat_cli_install_plan(
    shared: State<'_, Shared>,
    chats: State<'_, Arc<Chats>>,
    agent: String,
) -> Result<catch_domain::CliInstallView, CommandError> {
    let chats = chats.inner().clone();
    let adapters = shared.writer.adapters();
    blocking(move || chats.cli_install_plan(&adapters, &agent)).await
}

#[tauri::command]
#[specta::specta]
pub async fn chat_install_cli(
    shared: State<'_, Shared>,
    chats: State<'_, Arc<Chats>>,
    agent: String,
    sign_in: bool,
) -> Result<catch_domain::CliInstallResult, CommandError> {
    let chats = chats.inner().clone();
    let adapters = shared.writer.adapters();
    blocking(move || chats.install_cli(&adapters, &agent, sign_in)).await
}

#[tauri::command]
#[specta::specta]
pub fn chat_cancel_cli_install(chats: State<'_, Arc<Chats>>, agent: String, operation: String) -> bool {
    chats.cancel_cli_install(&agent, &operation)
}

#[tauri::command]
#[specta::specta]
pub async fn chat_cli_update_plan(
    shared: State<'_, Shared>,
    chats: State<'_, Arc<Chats>>,
    agent: String,
) -> Result<catch_domain::CliUpdateView, CommandError> {
    let chats = chats.inner().clone();
    let adapters = shared.writer.adapters();
    blocking(move || chats.cli_update_plan(&adapters, &agent)).await
}

#[tauri::command]
#[specta::specta]
pub async fn chat_check_cli_update(
    shared: State<'_, Shared>,
    chats: State<'_, Arc<Chats>>,
    agent: String,
) -> Result<catch_domain::CliUpdateView, CommandError> {
    let chats = chats.inner().clone();
    let adapters = shared.writer.adapters();
    blocking(move || chats.check_cli_update(&adapters, &agent)).await
}

#[tauri::command]
#[specta::specta]
pub async fn chat_update_cli(
    shared: State<'_, Shared>,
    chats: State<'_, Arc<Chats>>,
    agent: String,
    plan_id: String,
) -> Result<catch_domain::CliUpdateResult, CommandError> {
    let chats = chats.inner().clone();
    let adapters = shared.writer.adapters();
    blocking(move || chats.update_cli(&adapters, &agent, &plan_id)).await
}

#[tauri::command]
#[specta::specta]
pub async fn chat_capabilities(
    shared: State<'_, Shared>,
    chats: State<'_, Arc<Chats>>,
) -> Result<Vec<ChatCapability>, CommandError> {
    let chats = chats.inner().clone();
    let adapters = shared.writer.adapters();
    blocking(move || Ok::<_, CommandError>(chats.capabilities(&adapters))).await
}

#[tauri::command]
#[specta::specta]
pub async fn chat_history(
    shared: State<'_, Shared>,
    agent: String,
    session_id: String,
    branch_id: Option<String>,
    known_revision: Option<String>,
) -> Result<ChatHistoryResponse, CommandError> {
    read_case(&shared, move |reads| {
        reads.chat_history(&agent, &session_id, branch_id.as_deref(), known_revision.as_deref())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn chat_history_detail(
    shared: State<'_, Shared>,
    agent: String,
    session_id: String,
    entry_id: String,
    branch_id: Option<String>,
) -> Result<catch_domain::ChatDetail, CommandError> {
    read_case(&shared, move |reads| {
        reads.chat_history_detail(&agent, &session_id, &entry_id, branch_id.as_deref())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn chat_history_image(
    shared: State<'_, Shared>,
    agent: String,
    session_id: String,
    entry_id: String,
    branch_id: Option<String>,
) -> Result<catch_domain::ChatDetail, CommandError> {
    read_case(&shared, move |reads| {
        reads.chat_history_image(&agent, &session_id, &entry_id, branch_id.as_deref())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn chat_reference_preview(
    shared: State<'_, Shared>,
    chats: State<'_, Arc<Chats>>,
    scope: catch_domain::ChatFileScope,
    entry_id: String,
    target: String,
    kind: catch_domain::ChatFileReferenceKind,
) -> Result<catch_domain::ChatFilePreview, CommandError> {
    let chats = chats.inner().clone();
    let adapters = shared.writer.adapters();
    read(&shared, move |reader| chats.preview_reference(&adapters, reader, &scope, &entry_id, &target, kind))
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn chat_open(
    shared: State<'_, Shared>,
    chats: State<'_, Arc<Chats>>,
    agent: String,
    session_id: String,
) -> Result<ChatSnapshot, CommandError> {
    let chats = chats.inner().clone();
    let adapters = shared.writer.adapters();
    read(&shared, move |reader| chats.open(&adapters, reader, &agent, &session_id)).await
}

#[tauri::command]
#[specta::specta]
pub fn chat_snapshot(chats: State<'_, Arc<Chats>>, runtime_id: String) -> Result<ChatSnapshot, CommandError> {
    chats.snapshot(&runtime_id).map_err(Into::into)
}

#[tauri::command]
#[specta::specta]
pub fn chat_list(chats: State<'_, Arc<Chats>>) -> Vec<ChatSnapshot> {
    chats.list()
}

#[tauri::command]
#[specta::specta]
pub fn chat_changes(
    chats: State<'_, Arc<Chats>>,
    runtime_id: String,
    cursor: Option<u32>,
) -> Result<catch_domain::ChatDelta, CommandError> {
    chats.changes(&runtime_id, cursor).map_err(Into::into)
}

#[tauri::command]
#[specta::specta]
pub fn chat_prompt(
    chats: State<'_, Arc<Chats>>,
    runtime_id: String,
    text: String,
) -> Result<(), CommandError> {
    chats.prompt(&runtime_id, &text).map_err(Into::into)
}

#[tauri::command]
#[specta::specta]
pub async fn chat_steer(
    chats: State<'_, Arc<Chats>>,
    runtime_id: String,
    turn: u32,
    text: String,
) -> Result<ChatSteerOutcome, CommandError> {
    Ok(chats.steer(&runtime_id, turn, text).await)
}

#[tauri::command]
#[specta::specta]
pub fn chat_cancel(chats: State<'_, Arc<Chats>>, runtime_id: String) -> Result<(), CommandError> {
    chats.cancel(&runtime_id).map_err(Into::into)
}

#[tauri::command]
#[specta::specta]
pub fn chat_respond(
    chats: State<'_, Arc<Chats>>,
    runtime_id: String,
    request_id: String,
    answer_json: String,
) -> Result<(), CommandError> {
    chats.respond(&runtime_id, &request_id, &answer_json).map_err(Into::into)
}

#[tauri::command]
#[specta::specta]
pub async fn chat_detail(
    chats: State<'_, Arc<Chats>>,
    runtime_id: String,
    entry_id: String,
    expected_revision: Option<String>,
) -> Result<catch_domain::ChatDetail, CommandError> {
    let chats = chats.inner().clone();
    blocking(move || chats.detail_versioned(&runtime_id, &entry_id, expected_revision.as_deref())).await
}

#[tauri::command]
#[specta::specta]
pub fn chat_close(chats: State<'_, Arc<Chats>>, runtime_id: String) -> Result<(), CommandError> {
    chats.close(&runtime_id).map_err(Into::into)
}

#[tauri::command]
#[specta::specta]
pub fn chat_redact(text: String) -> ContextText {
    catch_chat::redact_text(&text)
}

#[tauri::command]
#[specta::specta]
pub async fn chat_prepare_handoff(
    shared: State<'_, Shared>,
    chats: State<'_, Arc<Chats>>,
    agent: String,
    session_id: String,
    target: String,
    text: catch_domain::ChatHandoffText,
    working_directory: Option<String>,
) -> Result<catch_domain::ChatHandoff, CommandError> {
    let chats = chats.inner().clone();
    let adapters = shared.writer.adapters();
    read(&shared, move |reader| {
        let directory = working_directory.as_deref();
        chats.prepare_handoff(&adapters, reader, &agent, &session_id, &target, &text, directory)
    })
    .await
}
#[tauri::command]
#[specta::specta]
pub async fn chat_start_handoff(
    shared: State<'_, Shared>,
    chats: State<'_, Arc<Chats>>,
    reporting: State<'_, crate::commands::telemetry::Reporting>,
    id: String,
) -> Result<ChatSnapshot, CommandError> {
    let chats = chats.inner().clone();
    let adapters = shared.writer.adapters();
    // Read before the start consumes the preview, so a failed start still names its agent.
    let agent = chats.handoff_target(&id).unwrap_or_else(|| "other".to_owned());
    let started = blocking(move || chats.start_handoff(&adapters, &id)).await;
    reporting.record(catch_telemetry::Usage::ResumedInAgent { agent, launched: started.is_ok() });
    started
}
#[tauri::command]
#[specta::specta]
pub fn chat_discard_handoff(chats: State<'_, Arc<Chats>>, id: String) {
    chats.discard_handoff(&id);
}
#[tauri::command]
#[specta::specta]
pub async fn chat_relays(shared: State<'_, Shared>) -> Result<Vec<catch_domain::ChatRelay>, CommandError> {
    read(&shared, catch_store::Reader::chat_relays).await
}

#[tauri::command]
#[specta::specta]
pub async fn chat_file_history(
    shared: State<'_, Shared>,
    chats: State<'_, Arc<Chats>>,
    agent: String,
    session_id: String,
    runtime_id: Option<String>,
    path: String,
) -> Result<String, CommandError> {
    let chats = chats.inner().clone();
    read(&shared, move |reader| chats.file_history(reader, &agent, &session_id, runtime_id.as_deref(), &path))
        .await
}
#[tauri::command]
#[specta::specta]
pub async fn chat_reveal_file(
    shared: State<'_, Shared>,
    chats: State<'_, Arc<Chats>>,
    agent: String,
    session_id: String,
    runtime_id: Option<String>,
    path: String,
) -> Result<(), CommandError> {
    let (chats, host) = (chats.inner().clone(), shared.host.clone());
    read(&shared, move |reader| {
        let file = chats.observed_path(reader, &agent, &session_id, runtime_id.as_deref(), &path)?;
        open::reveal_observed(&host, &file).map_err(CommandError::from)
    })
    .await
}
