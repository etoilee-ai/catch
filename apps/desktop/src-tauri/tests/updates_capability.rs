//! macOS and Windows have the same features (ADR-0010): both release platforms grant the window
//! the in-app update capability. Each platform file replaces the main configuration's capability
//! list, so a capability added for one platform must be added for the other as well.

use serde_json::Value;

fn capabilities(config: &str) -> Value {
    let config: Value = serde_json::from_str(config).expect("the configuration is JSON");
    config["app"]["security"]["capabilities"].clone()
}

#[test]
fn macos_and_windows_grant_the_same_capabilities_including_updates() {
    let macos = capabilities(include_str!("../tauri.macos.conf.json"));
    let windows = capabilities(include_str!("../tauri.windows.conf.json"));
    assert_eq!(macos, serde_json::json!(["default", "updates"]));
    assert_eq!(windows, macos, "tauri.windows.conf.json must grant what tauri.macos.conf.json grants");
    let updates: Value =
        serde_json::from_str(include_str!("../capabilities/updates.json")).expect("the capability is JSON");
    assert_eq!(updates["platforms"], serde_json::json!(["macOS", "windows"]));
}
