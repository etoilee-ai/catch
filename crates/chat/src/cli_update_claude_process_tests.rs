//! The CLI and updater are isolated executables, never the developer's installed agent.
#![cfg(unix)]

use catch_domain::{CliUpdateFailure, HostEnv};
use std::os::unix::fs::{PermissionsExt, symlink};

use crate::Chats;

fn setup(version_output: &str, update: &str) -> (tempfile::TempDir, Chats, Vec<catch_source::SourceAdapter>) {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path();
    let version = home.join(".local/share/claude/versions/2.1.89");
    std::fs::create_dir_all(version.parent().unwrap()).unwrap();
    std::fs::create_dir_all(home.join(".local/bin")).unwrap();
    std::fs::create_dir_all(home.join("agents")).unwrap();
    std::fs::write(
        &version,
        format!("#!/bin/sh\ncase \"$1\" in\n--version) {version_output};;\nupdate) {update};;\nesac\n"),
    )
    .unwrap();
    std::fs::set_permissions(&version, std::fs::Permissions::from_mode(0o755)).unwrap();
    symlink(&version, home.join(".local/bin/claude")).unwrap();
    std::fs::write(home.join("agents/claude-agent-acp"), "test adapter").unwrap();
    let host = HostEnv { home: home.into(), vars: [("PATH".into(), "/usr/bin:/bin".into())].into() };
    let adapters = vec![catch_adapter_claude_code::adapter(&host)];
    let chats = Chats::new(host, home.into(), || {});
    (temp, chats, adapters)
}

#[test]
fn claude_without_a_minimum_version_still_checks_the_cli_after_update() {
    let (_temp, chats, adapters) = setup("printf 'broken executable output'", "exit 0");
    assert_eq!(
        chats
            .update_cli(
                &adapters,
                "claude-code",
                &chats.cli_update_plan(&adapters, "claude-code").unwrap().plan_id.unwrap_or_default()
            )
            .unwrap()
            .failure,
        Some(CliUpdateFailure::VerificationFailed)
    );
}

#[test]
fn native_claude_uses_its_own_updater_and_checks_version_without_starting_a_prompt() {
    let (temp, chats, adapters) = setup("printf '2.1.89 (Claude Code)'", "printf updated > update-ran");
    assert!(chats.cli_update_plan(&adapters, "claude-code").unwrap().plan.automatic);
    assert_eq!(
        chats
            .update_cli(
                &adapters,
                "claude-code",
                &chats.cli_update_plan(&adapters, "claude-code").unwrap().plan_id.unwrap_or_default()
            )
            .unwrap()
            .failure,
        None
    );
    assert_eq!(std::fs::read_to_string(temp.path().join("update-ran")).unwrap(), "updated");
    assert!(chats.list().is_empty());
}

#[test]
fn native_claude_failure_keeps_the_selected_launcher_command() {
    let (_temp, chats, adapters) = setup("printf '2.1.89 (Claude Code)'", "printf EACCES >&2; exit 1");
    let plan = chats.cli_update_plan(&adapters, "claude-code").unwrap();
    assert_eq!(plan.plan.commands[0].method, catch_domain::CliUpdateMethod::Native);
    assert!(plan.plan.commands[0].command.ends_with("'update'"));
    let result = chats
        .update_cli(
            &adapters,
            "claude-code",
            &chats.cli_update_plan(&adapters, "claude-code").unwrap().plan_id.unwrap_or_default(),
        )
        .unwrap();
    assert_eq!(result.failure, Some(CliUpdateFailure::Failed));
    assert!(result.detail.unwrap().as_str().contains("EACCES"));
}
