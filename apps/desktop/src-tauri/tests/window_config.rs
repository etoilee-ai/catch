//! Tauri replaces a configuration's arrays with a platform file's instead of merging them, so the
//! macOS window list repeats the main window's settings to add its own title bar. This keeps the
//! copy equal to `tauri.conf.json` apart from the keys only macOS has.

use serde_json::Value;

/// The window settings `tauri.macos.conf.json` adds: the design's window without a title bar.
const MACOS_ONLY: [&str; 3] = ["titleBarStyle", "hiddenTitle", "trafficLightPosition"];

fn windows(config: &str) -> Vec<Value> {
    let config: Value = serde_json::from_str(config).expect("the configuration is JSON");
    config["app"]["windows"].as_array().expect("the configuration lists its windows").clone()
}

#[test]
fn the_macos_window_differs_from_the_main_one_only_in_its_title_bar() {
    let main = windows(include_str!("../tauri.conf.json"));
    let mut macos = windows(include_str!("../tauri.macos.conf.json"));
    for window in &mut macos {
        let settings = window.as_object_mut().expect("a window is an object");
        for key in MACOS_ONLY {
            assert!(settings.remove(key).is_some(), "the macOS window sets {key}");
        }
    }
    assert_eq!(
        macos, main,
        "tauri.macos.conf.json replaces the window list of tauri.conf.json: change a shared window \
         setting in both files"
    );
}
