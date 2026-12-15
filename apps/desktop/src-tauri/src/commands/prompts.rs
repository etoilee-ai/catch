//! Commands of 我的提示词: what the user sent agents, and which sentences are common.

use catch_domain::MyPrompts;
use tauri::State;

use super::{CommandError, read_case, write};
use crate::sync::Shared;

/// Every prompt the user sent, most recent first, and 常用.
#[tauri::command]
#[specta::specta]
pub async fn my_prompts(shared: State<'_, Shared>) -> Result<MyPrompts, CommandError> {
    read_case(&shared, catch_engine::reads::Reads::my_prompts).await
}

/// Puts `sentence` (a prompt's or a 常用 entry's) in 常用, or takes it out.
#[tauri::command]
#[specta::specta]
pub async fn set_prompt_common(
    shared: State<'_, Shared>,
    sentence: String,
    common: bool,
) -> Result<(), CommandError> {
    write(&shared, move |edit| edit.set_prompt_common(&sentence, common)).await
}
