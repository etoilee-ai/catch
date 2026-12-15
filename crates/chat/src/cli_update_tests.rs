//! Installer tests use isolated fake CLIs and package managers, never a real global installation.

#![cfg(unix)]

use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};

use catch_domain::{CliInstallAction, CliMaintenanceBlocked, CliUpdateFailure, HostEnv};
use catch_source::SourceAdapter;

use crate::Chats;

fn executable(path: &Path, text: &str) {
    std::fs::write(path, text).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

fn setup(installer: &str) -> (tempfile::TempDir, Chats, Vec<SourceAdapter>, PathBuf) {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let bin = root.join("node/bin");
    let package = root.join("node/lib/node_modules/@openai/codex");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::create_dir_all(&package).unwrap();
    std::fs::create_dir_all(root.join("agents")).unwrap();
    std::fs::write(package.join("package.json"), r#"{"name":"@openai/codex"}"#).unwrap();
    let version = root.join("version");
    std::fs::write(&version, "0.169.0").unwrap();
    executable(
        &package.join("codex"),
        &format!("#!/bin/sh\nprintf 'codex-cli '; cat '{}'\n", version.display()),
    );
    symlink(package.join("codex"), bin.join("codex")).unwrap();
    executable(&bin.join("npm"), installer);
    std::fs::write(root.join("agents/codex-acp.mjs"), "").unwrap();
    std::fs::write(root.join("agents/codex-node"), "").unwrap();
    let host = HostEnv {
        home: root.into(),
        vars: [("PATH".into(), format!("{}:/usr/bin:/bin", bin.display()).into())].into(),
    };
    let adapters = vec![catch_adapter_codex::adapter(&host)];
    let chats = Chats::new(host, root.into(), || {});
    (temp, chats, adapters, version)
}

#[test]
fn an_explicit_update_verifies_the_selected_cli_after_the_installer_succeeds() {
    let (_temp, chats, adapters, version) = setup("#!/bin/sh\nprintf '0.173.0' > version\n");
    assert!(!chats.capabilities(&adapters)[0].available);
    assert!(chats.cli_update_plan(&adapters, "codex").unwrap().plan.automatic);
    let updated = chats
        .update_cli(
            &adapters,
            "codex",
            &chats.cli_update_plan(&adapters, "codex").unwrap().plan_id.unwrap_or_default(),
        )
        .unwrap();
    assert_eq!(updated.failure, None);
    assert_eq!(std::fs::read_to_string(version).unwrap(), "0.173.0");
    assert!(chats.capabilities(&adapters)[0].available);
    let shutdown = chats.request_shutdown();
    shutdown.wait(std::time::Instant::now()).unwrap();
}

#[test]
fn successful_installer_exit_is_not_success_when_the_cli_is_still_old() {
    let (_temp, chats, adapters, _) = setup("#!/bin/sh\nexit 0\n");
    let updated = chats
        .update_cli(
            &adapters,
            "codex",
            &chats.cli_update_plan(&adapters, "codex").unwrap().plan_id.unwrap_or_default(),
        )
        .unwrap();
    assert_eq!(updated.failure, Some(CliUpdateFailure::VerificationFailed));
    assert!(!chats.capabilities(&adapters)[0].available);
}

#[test]
fn installer_failure_keeps_the_same_manual_command_and_redacts_diagnostics() {
    let (_temp, chats, adapters, _) =
        setup("#!/bin/sh\nprintf 'API_TOKEN=diagnosticSecretToken123' >&2\nexit 1\n");
    let before = chats.cli_update_plan(&adapters, "codex").unwrap();
    let updated = chats
        .update_cli(
            &adapters,
            "codex",
            &chats.cli_update_plan(&adapters, "codex").unwrap().plan_id.unwrap_or_default(),
        )
        .unwrap();
    assert_eq!(updated.failure, Some(CliUpdateFailure::Failed));
    let detail = updated.detail.unwrap();
    assert!(detail.as_str().contains("API_TOKEN"));
    assert!(!detail.as_str().contains("diagnosticSecretToken123"));
    assert_eq!(
        before.plan.commands[0].command,
        chats.cli_update_plan(&adapters, "codex").unwrap().plan.commands[0].command
    );
}

#[test]
fn duplicate_updates_and_new_starts_cannot_race_maintenance() {
    let (_temp, chats, adapters, _) = setup("#!/bin/sh\nexit 0\n");
    let _maintenance = chats.cli_maintenance.write().unwrap();
    assert_eq!(
        chats
            .update_cli(
                &adapters,
                "codex",
                &chats.cli_update_plan(&adapters, "codex").unwrap().plan_id.unwrap_or_default()
            )
            .unwrap()
            .failure,
        Some(CliUpdateFailure::Updating)
    );
    let view = chats.cli_update_plan(&adapters, "codex").unwrap();
    assert!(view.plan.automatic, "host admission must not replace the library's installation facts");
    assert_eq!(view.blocked, Some(CliMaintenanceBlocked::Updating));
}

#[test]
fn closing_a_ui_slot_does_not_allow_installation_before_its_process_tree_exits() {
    let (_temp, chats, adapters, _) = setup("#!/bin/sh\nexit 0\n");
    let mut process_work = chats.shutdown.admit().unwrap();
    chats.track_cli_process("codex", "closed-runtime", process_work.completion());
    // The page removed the slot, but cleanup still owns a process tree.
    assert!(chats.slots.lock().unwrap().is_empty());
    let view = chats.cli_update_plan(&adapters, "codex").unwrap();
    assert!(view.plan.automatic);
    assert_eq!(view.blocked, Some(CliMaintenanceBlocked::ActiveChats));
    let install = chats.cli_install_plan(&adapters, "codex").unwrap();
    assert_eq!(install.plan.action, CliInstallAction::Update);
    assert_eq!(install.blocked, Some(CliMaintenanceBlocked::ActiveChats));
    assert_eq!(install.plan_id, None);
    assert_eq!(
        chats
            .update_cli(
                &adapters,
                "codex",
                &chats.cli_update_plan(&adapters, "codex").unwrap().plan_id.unwrap_or_default()
            )
            .unwrap()
            .failure,
        Some(CliUpdateFailure::ActiveChats)
    );
    assert_eq!(
        chats.install_cli(&adapters, "codex", true).unwrap().failure,
        Some(catch_domain::CliInstallFailure::ActiveChats)
    );
    process_work.confirm();
    assert_eq!(chats.cli_update_plan(&adapters, "codex").unwrap().blocked, None);
}

#[test]
fn an_ordinary_chat_start_does_not_make_the_update_plan_report_an_installer() {
    let (_temp, chats, adapters, _) = setup("#!/bin/sh\nexit 0\n");
    let _starting = chats.cli_maintenance.read().unwrap();
    assert!(
        chats.cli_update_plan(&adapters, "codex").unwrap().plan.automatic,
        "ordinary chat starts must share admission; only an installer excludes launches"
    );
    let cwd = chats.host().home.to_string_lossy().into_owned();
    assert!(
        matches!(
            chats.start(&adapters, "codex", &cwd, None, None, None),
            Err(crate::ChatError::Setup(catch_domain::ChatSetupFailure::OldCli { .. }))
        ),
        "a second start reaches its own version check instead of failing maintenance admission"
    );
}

#[cfg(target_os = "macos")]
#[test]
fn a_homebrew_update_refreshes_stale_metadata_before_upgrading() {
    let (temp, chats, adapters, _) = setup(
        "#!/bin/sh\ncase \"$1\" in\nupdate) test \"$2\" = --force || exit 11; printf '0.173.0' > catalog;;\nupgrade) if test -f catalog; then cat catalog > version; fi;;\nesac\nprintf '%s\\n' \"$1\" >> installer-steps\n",
    );
    make_homebrew(&temp);
    let plan = chats.cli_update_plan(&adapters, "codex").unwrap();
    assert!(plan.plan.automatic);
    let result = chats
        .update_cli(
            &adapters,
            "codex",
            &chats.cli_update_plan(&adapters, "codex").unwrap().plan_id.unwrap_or_default(),
        )
        .unwrap();
    assert_eq!(
        result.failure, None,
        "stale metadata must not leave a successful installer on an incompatible version"
    );
    assert_eq!(std::fs::read_to_string(temp.path().join("installer-steps")).unwrap(), "update\nupgrade\n");
    assert!(plan.plan.commands[0].command.contains("'update' '--force'"));
}

#[test]
fn a_startup_probe_does_not_ask_the_user_to_close_nonexistent_chats() {
    let (_temp, chats, adapters, _) = setup("#!/bin/sh\nexit 0\n");
    let _starting = chats.cli_maintenance.read().unwrap();
    assert!(chats.slots.lock().unwrap().is_empty());
    assert_eq!(
        chats
            .update_cli(
                &adapters,
                "codex",
                &chats.cli_update_plan(&adapters, "codex").unwrap().plan_id.unwrap_or_default()
            )
            .unwrap()
            .failure,
        Some(CliUpdateFailure::Starting),
        "startup contention needs its own retry advice"
    );
}

#[cfg(target_os = "macos")]
fn make_homebrew(temp: &tempfile::TempDir) {
    let prefix = temp.path().join("node");
    let cask = prefix.join("Caskroom/codex/0.169.0");
    std::fs::create_dir_all(&cask).unwrap();
    let bin = prefix.join("bin");
    std::fs::copy(prefix.join("lib/node_modules/@openai/codex/codex"), cask.join("codex")).unwrap();
    std::fs::remove_file(bin.join("codex")).unwrap();
    symlink(cask.join("codex"), bin.join("codex")).unwrap();
    std::fs::rename(bin.join("npm"), bin.join("brew")).unwrap();
}

#[cfg(target_os = "macos")]
#[test]
fn an_unrelated_tap_failure_does_not_block_a_compatible_target_upgrade() {
    let (temp, chats, adapters, _) = setup(
        "#!/bin/sh\ncase \"$1\" in\nupdate) printf '0.173.0' > catalog; echo 'unrelated tap failed' >&2; exit 4;;\ninfo) printf '{\"casks\":[{\"token\":\"codex\",\"version\":\"0.173.0\"}]}' ;;\nupgrade) cat catalog > version;;\nesac\n",
    );
    make_homebrew(&temp);
    let result = chats
        .update_cli(
            &adapters,
            "codex",
            &chats.cli_update_plan(&adapters, "codex").unwrap().plan_id.unwrap_or_default(),
        )
        .unwrap();
    assert_eq!(result.failure, None, "the targeted upgrade must still run after another tap fails");
    assert!(chats.capabilities(&adapters)[0].available);
    let command = &chats.cli_update_plan(&adapters, "codex").unwrap().plan.commands[0].command;
    assert!(command.contains(" && "), "manual recovery must stop if refresh fails");
}

#[test]
fn external_update_disables_the_desktop_action_until_its_lock_is_released() {
    let (_temp, chats, adapters, _) = setup("#!/bin/sh\nexit 0\n");
    let host = chats.host();
    let external = catch_cli_maintenance::Maintenance::acquire(&host).unwrap();
    let plan = chats.cli_update_plan(&adapters, "codex").unwrap();
    assert!(plan.plan.automatic);
    assert_eq!(plan.plan.reason, None);
    assert_eq!(plan.blocked, Some(CliMaintenanceBlocked::Updating));
    assert_eq!(
        chats
            .update_cli(
                &adapters,
                "codex",
                &chats.cli_update_plan(&adapters, "codex").unwrap().plan_id.unwrap_or_default()
            )
            .unwrap()
            .failure,
        Some(CliUpdateFailure::Updating)
    );
    drop(external);
    assert_eq!(chats.cli_update_plan(&adapters, "codex").unwrap().blocked, None);
}

#[cfg(target_os = "macos")]
#[test]
fn a_stale_cask_reports_recovery_without_replacing_the_desktop_cli() {
    let (temp, chats, adapters, version) = setup(
        r#"#!/bin/sh
case "$1" in
    update) echo 'catalog refresh failed' >&2; exit 1;;
    info) echo '{"casks":[{"token":"codex","version":"0.168.0"}]}';;
    upgrade) echo '0.168.0' > version;;
esac
"#,
    );
    make_homebrew(&temp);
    let result = chats
        .update_cli(
            &adapters,
            "codex",
            &chats.cli_update_plan(&adapters, "codex").unwrap().plan_id.unwrap_or_default(),
        )
        .unwrap();
    assert_eq!(result.failure, Some(CliUpdateFailure::Failed));
    let detail = result.detail.unwrap();
    assert!(detail.as_str().contains("0.168.0"));
    assert!(detail.as_str().contains("brew update"));
    assert_eq!(std::fs::read_to_string(version).unwrap(), "0.169.0");
}

#[test]
fn equivalent_plan_reads_keep_the_confirmation_id_across_both_entry_points() {
    let (_temp, chats, adapters, _) = setup("#!/bin/sh\nexit 0\n");
    let first = chats.cli_update_plan(&adapters, "codex").unwrap();
    assert!(first.plan_id.is_some());
    let wire = serde_json::to_value(&first).unwrap();
    assert_eq!(wire["automatic"], true);
    assert_eq!(wire["plan_id"], first.plan_id.as_deref().unwrap());
    assert!(wire.get("plan").is_none(), "the public update fields stay flat on the wire");
    assert_eq!(chats.cli_update_plan(&adapters, "codex").unwrap().plan_id, first.plan_id);
    assert_eq!(chats.cli_install_plan(&adapters, "codex").unwrap().plan_id, first.plan_id);
}

#[test]
fn an_unbound_automatic_plan_keeps_library_facts_without_authorizing_execution() {
    let (temp, chats, adapters, version) = setup("#!/bin/sh\ntouch installer-ran\n");
    let previous = chats.cli_update_plan(&adapters, "codex").unwrap().plan_id.unwrap();
    let recipe = adapters[0].setup.chat.as_ref().unwrap().cli_update.as_ref().unwrap();
    let (_, relative) = recipe.npm_platform_binaries[0];
    let payload = temp.path().join("node/lib/node_modules/@openai/codex").join(relative);
    std::fs::create_dir_all(payload.parent().unwrap()).unwrap();
    symlink(&payload, &payload).unwrap();

    let public = catch_cli_maintenance::plan_update(&chats.host(), (&adapters[0]).into());
    assert!(public.installation.plan.automatic);
    assert!(public.target_key.is_none(), "an unreadable payload cannot bind an executable target");
    let view = chats.cli_update_plan(&adapters, "codex").unwrap();
    assert!(view.plan.automatic, "Catch must retain the library's automatic-update fact");
    assert!(view.plan_id.is_none());
    for id in [previous.as_str(), ""] {
        assert_eq!(
            chats.update_cli(&adapters, "codex", id).unwrap().failure,
            Some(CliUpdateFailure::PlanChanged)
        );
    }
    assert!(!temp.path().join("installer-ran").exists());
    assert_eq!(std::fs::read_to_string(version).unwrap(), "0.169.0");
}

#[test]
fn an_incorrect_plan_id_cannot_consume_the_plan_the_user_reviewed() {
    let (_temp, chats, adapters, _) = setup("#!/bin/sh\nprintf '0.173.0' > version\n");
    let id = chats.cli_update_plan(&adapters, "codex").unwrap().plan_id.unwrap();
    assert_eq!(
        chats.update_cli(&adapters, "codex", "old-page").unwrap().failure,
        Some(CliUpdateFailure::PlanChanged)
    );
    assert_eq!(chats.update_cli(&adapters, "codex", &id).unwrap().failure, None);
    assert_eq!(
        chats.update_cli(&adapters, "codex", &id).unwrap().failure,
        Some(CliUpdateFailure::PlanChanged)
    );
}

#[test]
fn replacing_the_reviewed_cli_requires_another_confirmation_before_execution() {
    let (temp, chats, adapters, version) = setup("#!/bin/sh\nprintf '0.173.0' > version\n");
    let id = chats.cli_update_plan(&adapters, "codex").unwrap().plan_id.unwrap();
    let cli = temp.path().join("node/lib/node_modules/@openai/codex/codex");
    let replacement = cli.with_extension("replacement");
    std::fs::copy(&cli, &replacement).unwrap();
    std::fs::rename(replacement, cli).unwrap();
    assert_eq!(
        chats.update_cli(&adapters, "codex", &id).unwrap().failure,
        Some(CliUpdateFailure::PlanChanged)
    );
    assert_eq!(std::fs::read_to_string(version).unwrap(), "0.169.0");
}

#[test]
fn source_configuration_changes_invalidate_old_plans_without_consuming_the_new_one() {
    let (_temp, chats, adapters, _) = setup("#!/bin/sh\nprintf '0.173.0' > version\n");
    let old = chats.cli_update_plan(&adapters, "codex").unwrap().plan_id.unwrap();
    let mut host = chats.host();
    host.vars.insert("TEST_CONFIGURATION".into(), "changed".into());
    chats.set_source_host(host);
    let new = chats.cli_update_plan(&adapters, "codex").unwrap().plan_id.unwrap();
    assert_ne!(old, new);
    assert_eq!(
        chats.update_cli(&adapters, "codex", &old).unwrap().failure,
        Some(CliUpdateFailure::PlanChanged)
    );
    assert_eq!(chats.update_cli(&adapters, "codex", &new).unwrap().failure, None);
}
