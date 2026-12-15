use std::path::Path;
use std::process::{Command, Output};
use std::sync::mpsc;
use std::time::Duration;

use catch_engine::instance::{Launch, claim};

#[test]
fn a_duplicate_launch_explains_why_it_exits_successfully() {
    let home = tempfile::tempdir().unwrap();
    let profile = home.path().join("profile");
    let Launch::First(instance) = claim(&profile).unwrap() else {
        panic!("the isolated profile must be free");
    };
    let (forwarded, launches) = mpsc::channel();
    instance.serve(move || forwarded.send(()).unwrap()).unwrap();

    let output = launch(home.path(), &profile).unwrap();

    assert!(output.status.success(), "{:?}", output.status);
    launches.recv_timeout(Duration::from_secs(10)).expect("the running app is asked to come forward");
    let stderr = String::from_utf8(output.stderr).unwrap();
    assert!(stderr.contains("Catch is already running"), "ADR-0002 §7: {stderr}");
    assert!(stderr.contains("This launch exits normally"), "{stderr}");
    assert!(stderr.contains("Asked the running Catch to bring its window forward"), "{stderr}");
    if cfg!(debug_assertions) {
        assert!(stderr.contains("pnpm dev"), "{stderr}");
        assert!(stderr.contains("SIGTERM"), "{stderr}");
    }

    drop(instance);
    home.close().unwrap();
}

#[test]
fn a_duplicate_launch_reports_a_failed_wake_request_and_how_to_recover() {
    let home = tempfile::tempdir().unwrap();
    let profile = home.path().join("profile");
    let Launch::First(instance) = claim(&profile).unwrap() else {
        panic!("the isolated profile must be free");
    };
    std::fs::remove_file(profile.join("app.port")).unwrap();

    let output = launch(home.path(), &profile).unwrap();
    assert!(output.status.success(), "{:?}", output.status);
    let stderr = String::from_utf8(output.stderr).unwrap();
    assert!(stderr.contains("Catch is already running"), "ADR-0002 §7: {stderr}");
    assert!(stderr.contains("Could not ask the running Catch to come forward"), "{stderr}");
    assert!(stderr.contains("Switch to its window"), "{stderr}");
    assert!(stderr.contains("quit it and try again"), "{stderr}");
    assert!(!stderr.contains("bring its window forward"), "{stderr}");

    drop(instance);
    home.close().unwrap();
}

fn launch(home: &Path, profile: &Path) -> std::io::Result<Output> {
    let mut command = Command::new(env!("CARGO_BIN_EXE_catch-desktop"));
    command.env_clear();
    // Windows sockets do not start without SystemRoot, so the wake request could never connect.
    if let Some(root) = std::env::var_os("SYSTEMROOT") {
        command.env("SYSTEMROOT", root);
    }
    command
        .env("HOME", home)
        .env("USERPROFILE", home)
        .env("CATCH_DATA_DIR", profile)
        .env("CLAUDE_CONFIG_DIR", home.join("claude"))
        .env("CODEX_HOME", home.join("codex"))
        .output()
}
