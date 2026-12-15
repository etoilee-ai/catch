use super::{CommandError, blocking};
use catch_engine::background_archive::{BackgroundArchiveSettings, Manager};
use std::sync::Arc;
use tauri::State;

#[tauri::command]
#[specta::specta]
pub fn open_login_items() -> Result<(), CommandError> {
    catch_engine::background_archive::open_login_items()
        .map_err(|error| CommandError::from(catch_store::StoreError::Io(error)))
}

#[tauri::command]
#[specta::specta]
pub async fn background_archive_settings(
    manager: State<'_, Arc<Manager>>,
) -> Result<BackgroundArchiveSettings, CommandError> {
    let manager = Arc::clone(manager.inner());
    blocking(move || {
        manager.settings().map_err(|error| CommandError::from(catch_store::StoreError::Io(error)))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn set_background_archive(
    manager: State<'_, Arc<Manager>>,
    enabled: bool,
) -> Result<BackgroundArchiveSettings, CommandError> {
    let manager = Arc::clone(manager.inner());
    blocking(move || {
        manager.set(enabled).map_err(|error| CommandError::from(catch_store::StoreError::Io(error)))
    })
    .await
}
