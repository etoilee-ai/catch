//! The desktop shell. It composes the core (registry adapters handed to the engine), runs sync in
//! the background, and forwards UI commands to the store. It does no file or process IO of its
//! own; clippy enforces that below (see docs/ARCHITECTURE.md#apps).
#![deny(clippy::disallowed_methods, clippy::disallowed_types)]

mod chat_commands;
mod commands;
mod ipc;
mod launch_notice;
mod quit;
mod sync;
mod webview_recovery;

use std::sync::Arc;

use catch_domain::BuildChannel;
use catch_engine::instance::{Instance, Launch};
use tauri::Manager;
use tauri_specta::Event;

pub use ipc::{builder as ipc, export_bindings};
pub use sync::{DataChangedEvent, SyncState};

pub fn run() {
    let host = catch_source::host_env_from_process()
        .expect("Catch could not read the local environment to find agent sessions");
    let host = catch_source::cli_host(&host, &catch_registry::adapters(&host));
    let data_dir = catch_store::default_data_dir(&host);
    // One app per profile (ADR-0002 §7): a later launch on the same data directory brings the
    // running app forward and exits here, before it logs, opens a window, waits for the writer or
    // runs chats. Other profiles, each channel's own included, open beside it. A profile that
    // cannot be claimed, such as an unwritable directory, still opens; the store reports why. Only a
    // terminal shows these lines, for whoever launched Catch from one, so they are in English like
    // the rest of the app's terminal output; the window's text is the UI's.
    let instance = match catch_engine::instance::claim(&data_dir) {
        Ok(Launch::Running { forwarded }) => {
            launch_notice::show(forwarded);
            return;
        }
        Ok(Launch::First(instance)) => Some(instance),
        Err(_) => None,
    };
    #[expect(
        clippy::disallowed_methods,
        reason = "Tauri builds its generated context on its own thread with a larger stack"
    )]
    let context = tauri::generate_context!();
    let telemetry = catch_telemetry::open(
        &data_dir,
        &host,
        BuildChannel::current(),
        catch_telemetry::Config::built_in(),
        &context.package_info().version.to_string(),
    );
    let diagnostic_sink = telemetry.clone().map(|telemetry| -> catch_engine::runtime_log::DiagnosticSink {
        Box::new(move |code, details| telemetry.record_error(code, details))
    });
    catch_engine::runtime_log::init(&data_dir, diagnostic_sink);
    // Without a TLS client nothing is sent; recorded reports wait for a later launch.
    if let Some(telemetry) = &telemetry
        && let Ok(client) = catch_telemetry::Ureq::new()
    {
        telemetry.start(client);
    }
    if let Some(telemetry) = &telemetry {
        telemetry.launched();
    }
    let adapters = catch_registry::adapters(&host).into();
    let (shared, wakes) = sync::Shared::new(data_dir.clone(), adapters, host.clone());
    let ipc = ipc();
    let builder = tauri::Builder::default();
    #[cfg(any(target_os = "macos", windows))]
    let builder = if context.config().plugins.0.contains_key("updater") {
        builder.plugin(tauri_plugin_updater::Builder::new().build()).plugin(tauri_plugin_process::init())
    } else {
        builder
    };
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(webview_recovery::content_process_ended);
    #[cfg(any(target_os = "macos", windows))]
    let builder = builder.manage(webview_recovery::Reloads::default());
    builder
        .plugin(tauri_plugin_clipboard_manager::init())
        // The window may only pick folders, for the directories the user excludes
        // (capabilities/default.json); the shell also asks through it when the page keeps ending.
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        .invoke_handler(ipc.invoke_handler())
        .manage(shared)
        .manage(commands::telemetry::Reporting::new(telemetry))
        .manage(quit::Quit::default())
        .manage(webview_recovery::DialogText::default())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                quit::request(window.app_handle());
            }
        })
        .on_menu_event(|app, event| {
            if event.id() == quit::MENU_ID {
                quit::request(app);
            }
        })
        .setup(move |app| {
            ipc.mount_events(app);
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                webview_recovery::watch_webview2(window.as_ref());
            }
            #[cfg(target_os = "macos")]
            app.set_menu(quit::menu(app.handle())?)?;
            let resources = app.path().resource_dir()?;
            app.manage(commands::skills::AppCli::in_resources(&resources));
            app.manage(catch_engine::background_archive::Manager::start(
                &resources,
                &data_dir,
                &host,
                &catch_registry::adapters(&host),
                instance.as_ref(),
            ));
            if let Some(instance) = instance {
                let forward = app.handle().clone();
                // Without it a later launch still exits; only this window stays where it is.
                let _ = instance.serve(move || show_main_window(&forward));
                hold_until_exit(app, instance);
            }
            let handle = app.handle().clone();
            let recorder = app.handle().clone();
            let input_recorder = app.handle().clone();
            let chats = catch_chat::Chats::new(host.clone(), resources, move || {
                let _ = chat_commands::ChatChanged.emit(&handle);
            })
            .with_history_cache(app.state::<sync::Shared>().history_cache.clone())
            .with_runs(move |event| sync::record_chat_run(&recorder, event))
            .with_input_receipts(move |receipt| {
                let _ = input_recorder.state::<sync::Shared>().writer.record_input_receipt(receipt);
            });
            app.manage(Arc::new(chats));
            sync::start(app.handle(), wakes);
            Ok(())
        })
        .run(context)
        .expect("Catch could not start its window");
}

/// Holds the profile for this app. Tauri clears its resources in `cleanup_before_exit`, before
/// it exits and before "Install and restart" starts the replacement, which then finds the profile
/// free instead of handing over to the app that is going away.
struct ProfileLock {
    _instance: Instance,
}

impl tauri::Resource for ProfileLock {}

fn hold_until_exit<R: tauri::Runtime>(app: &impl Manager<R>, instance: Instance) {
    app.resources_table().add(ProfileLock { _instance: instance });
}

/// Brings the running app forward when the user launches Catch again. A window that cannot be
/// raised stays where it is; the user still has the running app, so there is nothing to report.
fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg(test)]
mod tests {
    use catch_engine::instance::{Launch, claim};

    use super::hold_until_exit;

    #[test]
    fn the_profile_is_free_before_tauri_restarts_the_app() {
        let dir = tempfile::tempdir().expect("a temporary profile");
        let app = tauri::test::mock_app();
        let Ok(Launch::First(instance)) = claim(dir.path()) else { panic!("the profile was free") };
        hold_until_exit(&app, instance);
        assert!(matches!(claim(dir.path()), Ok(Launch::Running { .. })));
        app.handle().cleanup_before_exit();
        let Ok(Launch::First(replacement)) = claim(dir.path()) else {
            panic!("the replacement must open instead of handing over to the app that is going away")
        };
        drop((replacement, app));
        dir.close().expect("nothing keeps the profile open");
    }

    /// The clipboard holds whatever the user copied anywhere, passwords included. The window writes
    /// it to copy context and has no reason to read it. The dialog plugin could also save files and
    /// show messages; the window only picks the directories the user excludes. Tauri would enable
    /// every file in `capabilities/`, so the configuration names the one this test reads.
    #[test]
    fn the_window_writes_the_clipboard_never_reads_it_and_only_picks_directories() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("the configuration is JSON");
        assert_eq!(config["app"]["security"]["capabilities"], serde_json::json!(["default"]));
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json"))
                .expect("the capability is JSON");
        let permissions = capability["permissions"].as_array().expect("a list of permissions");
        assert_eq!(granted(permissions, "clipboard-manager:"), ["clipboard-manager:allow-write-text"]);
        assert_eq!(granted(permissions, "dialog:"), ["dialog:allow-open"]);
    }

    /// The permissions of one plugin, named by its prefix, written as strings or as objects.
    fn granted<'a>(permissions: &'a [serde_json::Value], plugin: &str) -> Vec<&'a str> {
        permissions
            .iter()
            .filter_map(|permission| permission.as_str().or_else(|| permission["identifier"].as_str()))
            .filter(|permission| permission.starts_with(plugin))
            .collect()
    }
}
