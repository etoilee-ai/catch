//! Folders macOS protects (ADR-0011): which hold projects and what macOS answered there, and
//! reading in one when the user asks Catch to.

use catch_domain::{FolderAccess, ProtectedFolder};
use tauri::State;

use super::{CommandError, blocking, read_case, write};
use crate::sync::Shared;

/// The protected folders that hold listed projects, with what macOS answered in each.
#[tauri::command]
#[specta::specta]
pub async fn folder_access(shared: State<'_, Shared>) -> Result<Vec<FolderAccess>, CommandError> {
    read_case(&shared, catch_engine::reads::Reads::folder_access).await
}

/// Reads in `folder` as the user asked, so macOS asks them now; returns once they answered.
#[tauri::command]
#[specta::specta]
pub async fn request_folder_access(
    shared: State<'_, Shared>,
    folder: ProtectedFolder,
) -> Result<(), CommandError> {
    write(&shared, move |edit| edit.request_folder_access(folder)).await
}

/// Opens System Settings where the user lets apps into protected folders.
#[tauri::command]
#[specta::specta]
pub async fn open_privacy_settings() -> Result<(), CommandError> {
    blocking(catch_engine::open::open_privacy_settings).await
}
