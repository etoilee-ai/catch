//! Caller policy must reach planning and verification without public-library defaults.
#![cfg(unix)]

use std::{fs, os::unix::fs::PermissionsExt, path::Path, process::Command};

fn invoke(home: &Path, arguments: &[&str]) -> (bool, serde_json::Value) {
    let output = Command::new(env!("CARGO_BIN_EXE_catch-maintain"))
        .env_clear()
        .env("HOME", home)
        .env("PATH", home)
        .args(arguments)
        .output()
        .expect("run isolated Catch maintenance client");
    (
        output.status.success(),
        serde_json::from_slice(&output.stdout).expect("structured maintenance response"),
    )
}

#[test]
fn install_planning_and_verification_use_the_same_catch_floor_and_explicit_policy() {
    let home = tempfile::tempdir().unwrap();
    let cli = home.path().join("codex");
    fs::write(&cli, "#!/bin/sh\necho 'codex-cli 0.172.0'\n").unwrap();
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o755)).unwrap();
    let (success, plan) = invoke(home.path(), &["install-plan", "codex"]);
    assert!(success, "{plan}");
    assert_eq!(plan["action"], "update", "planning must apply Catch's own compatibility floor");
    let (success, verified) = invoke(home.path(), &["verify", "codex"]);
    assert!(!success, "a below-floor CLI must not verify: {verified}");
    assert_eq!(verified["minimum"], "0.173.0");
    assert_eq!(verified["meets_minimum"], false);

    let policy = ["--minimum", "0.170.0", "--channel-version", "0.172.0"];
    let mut arguments = vec!["install-plan", "codex"];
    arguments.extend(policy);
    let (success, plan) = invoke(home.path(), &arguments);
    assert!(success, "{plan}");
    assert_eq!(plan["action"], "ready");
    arguments[0] = "verify";
    let (success, verified) = invoke(home.path(), &arguments);
    assert!(success, "{verified}");
    assert_eq!(verified["minimum"], "0.170.0");
    assert_eq!(verified["channel_status"], "current");
}

#[test]
fn probe_errors_keep_structured_stage_and_category() {
    let home = tempfile::tempdir().unwrap();
    let cli = home.path().join("claude");
    fs::write(&cli, "#!/bin/sh\nexit 7\n").unwrap();
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o755)).unwrap();
    let (success, error) = invoke(home.path(), &["inspect", "claude-code"]);
    assert!(!success, "{error}");
    assert_eq!(error["category"], "probe");
    assert_eq!(error["stage"], "inspect");
}
