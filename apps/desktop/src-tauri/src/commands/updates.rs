use super::CommandError;

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateResource {
    rid: tauri::ResourceId,
    current_version: String,
    version: String,
    body: Option<String>,
    #[specta(type = std::collections::BTreeMap<String, specta_typescript::Unknown>)]
    raw_json: serde_json::Value,
}

/// Creates the resource used by Tauri's download and install commands, with a deadline
/// only for stalled reads. Metadata checks have their own short total deadline.
#[tauri::command]
#[specta::specta]
pub async fn check_app_update(webview: tauri::Webview) -> Result<Option<AppUpdateResource>, CommandError> {
    #[cfg(any(target_os = "macos", windows))]
    {
        use std::time::Duration;
        use tauri::Manager;
        use tauri_plugin_updater::UpdaterExt;

        if !webview.config().plugins.0.contains_key("updater") {
            return Ok(None);
        }
        let failed = |error: tauri_plugin_updater::Error| {
            CommandError::from(crate::commands::ShellError::UpdateCheckFailed {
                detail: catch_domain::SystemText::of(&error),
                retryable: true,
            })
        };
        let metadata_timeout = Duration::from_secs(15);
        let updater = webview
            .updater_builder()
            .timeout(metadata_timeout)
            .configure_client(move |client| {
                client.connect_timeout(metadata_timeout).read_timeout(Duration::from_secs(90))
            })
            .build()
            .map_err(failed)?;
        let update = updater.check().await.map_err(failed)?;
        Ok(update.map(|update| AppUpdateResource {
            current_version: update.current_version.clone(),
            version: update.version.clone(),
            body: update.body.clone(),
            raw_json: update.raw_json.clone(),
            rid: webview.resources_table().add(update),
        }))
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = webview;
        Ok(None)
    }
}

/// Stop accepting writes before the installer can replace bundled executables.
#[tauri::command]
#[specta::specta]
pub async fn prepare_app_update(
    app: tauri::AppHandle,
    allow_interrupt: bool,
) -> Result<Option<u32>, CommandError> {
    super::blocking(move || crate::quit::prepare_update(&app, allow_interrupt)).await
}
