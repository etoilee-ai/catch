//! Use an isolated moving launcher and fake self-updater; never update a real CLI.
#![cfg(unix)]

use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::Path;

use catch_domain::{CliUpdateFailure, CliUpdateMethod, HostEnv};
use catch_source::SourceAdapter;

use crate::Chats;

fn executable(path: &Path, text: &str) {
    std::fs::write(path, text).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

fn setup(update: &str) -> (tempfile::TempDir, Chats, Vec<SourceAdapter>) {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path();
    let config = home.join("agent home with 'quotes'");
    let root = config.join("packages/standalone");
    let old = root.join("releases/0.169.0-test/bin");
    let new = root.join("releases/0.173.0-test/bin");
    let bin = home.join("tools");
    for path in [&old, &new, &bin, &home.join("agents")] {
        std::fs::create_dir_all(path).unwrap();
    }
    executable(&new.join("codex"), "#!/bin/sh\nprintf 'codex-cli 0.173.0\\n'\n");
    executable(
        &old.join("codex"),
        &format!(
            r#"#!/bin/sh
case "$1" in
--version) printf 'codex-cli 0.169.0\n';;
update)
  [ -z "${{CODEX_MANAGED_BY_NPM+x}}${{CODEX_MANAGED_BY_BUN+x}}${{CODEX_MANAGED_BY_PNPM+x}}${{CODEX_MANAGED_BY_VITE_PLUS+x}}" ] || exit 9
  printf '%s' "$CODEX_HOME" > update-home
  printf '%s\n' "$@" > update-args
  {update}
  ;;
*) touch prompt-started; exit 10;;
esac
"#
        ),
    );
    symlink(root.join("releases/0.169.0-test"), root.join("current")).unwrap();
    symlink(root.join("current/bin/codex"), bin.join("codex")).unwrap();
    std::fs::write(home.join("agents/codex-acp.mjs"), "test adapter").unwrap();
    std::fs::write(home.join("agents/codex-node"), "test runtime").unwrap();
    let host = HostEnv {
        home: home.into(),
        vars: [
            ("HOME".into(), home.to_string_lossy().into_owned().into()),
            ("CODEX_HOME".into(), config.to_string_lossy().into_owned().into()),
            ("CODEX_INSTALL_DIR".into(), bin.to_string_lossy().into_owned().into()),
            ("CODEX_MANAGED_BY_NPM".into(), "1".into()),
            ("PATH".into(), format!("{}:/usr/bin:/bin", bin.display()).into()),
        ]
        .into(),
    };
    let adapters = vec![catch_adapter_codex::adapter(&host)];
    let chats = Chats::new(host, home.into(), || {});
    (temp, chats, adapters)
}

#[test]
fn standalone_update_relocates_the_cli_and_checks_the_new_version_without_a_prompt() {
    let (temp, chats, adapters) = setup(
        r#"rm "$CODEX_HOME/packages/standalone/current"
ln -s "$CODEX_HOME/packages/standalone/releases/0.173.0-test" "$CODEX_HOME/packages/standalone/current""#,
    );
    assert!(!chats.capabilities(&adapters)[0].available);
    let plan = chats.cli_update_plan(&adapters, "codex").unwrap();
    assert!(plan.plan.automatic);
    assert_eq!(plan.plan.commands[0].method, CliUpdateMethod::Native);
    assert_eq!(
        chats
            .update_cli(
                &adapters,
                "codex",
                &chats.cli_update_plan(&adapters, "codex").unwrap().plan_id.unwrap_or_default()
            )
            .unwrap()
            .failure,
        None
    );
    assert!(chats.capabilities(&adapters)[0].available);
    assert_eq!(std::fs::read_to_string(temp.path().join("update-args")).unwrap(), "update\n");
    assert_eq!(
        std::fs::read_to_string(temp.path().join("update-home")).unwrap(),
        temp.path().join("agent home with 'quotes'").to_string_lossy()
    );
    assert!(!temp.path().join("prompt-started").exists());
    assert!(chats.list().is_empty());
}

#[test]
fn standalone_successful_exit_cannot_bypass_version_verification() {
    let (_temp, chats, adapters) = setup("exit 0");
    assert_eq!(
        chats
            .update_cli(
                &adapters,
                "codex",
                &chats.cli_update_plan(&adapters, "codex").unwrap().plan_id.unwrap_or_default()
            )
            .unwrap()
            .failure,
        Some(CliUpdateFailure::VerificationFailed)
    );
    assert!(!chats.capabilities(&adapters)[0].available);
}

#[test]
fn standalone_failure_keeps_the_corresponding_manual_command() {
    let (_temp, chats, adapters) = setup("printf EACCES >&2; exit 1");
    let before = chats.cli_update_plan(&adapters, "codex").unwrap();
    assert!(before.plan.commands[0].command.ends_with("'update'"));
    let result = chats
        .update_cli(
            &adapters,
            "codex",
            &chats.cli_update_plan(&adapters, "codex").unwrap().plan_id.unwrap_or_default(),
        )
        .unwrap();
    assert_eq!(result.failure, Some(CliUpdateFailure::Failed));
    assert!(result.detail.unwrap().as_str().contains("EACCES"));
    assert_eq!(
        before.plan.commands[0].command,
        chats.cli_update_plan(&adapters, "codex").unwrap().plan.commands[0].command
    );
}

#[test]
fn checks_release_without_running_the_updater_and_only_binds_a_newer_version() {
    let (temp, chats, adapters) = setup("exit 0");
    for metadata in [None, Some("not json"), Some(r#"{"tag_name":"rust-v0.180.0-alpha.1"}"#)] {
        let result = chats.check_release(&adapters, "codex", |_| metadata.map(str::to_owned)).unwrap();
        assert!(result.check.is_none());
        assert!(result.plan_id.is_none());
    }
    for version in ["0.169.0", "0.168.9", "0.177.3"] {
        let result = chats
            .check_release(&adapters, "codex", |url| {
                assert_eq!(url, "https://releases.openai.com/codex/channels/latest");
                Some(format!(r#"{{"tag_name":"rust-v{version}"}}"#))
            })
            .unwrap();
        let check = result.check.unwrap();
        assert_eq!(check.current, "0.169.0");
        assert_eq!(check.latest, version);
        assert_eq!(check.available, version == "0.177.3");
        assert_eq!(result.plan_id.is_some(), check.available);
    }
    assert!(!temp.path().join("update-args").exists());
    assert!(chats.list().is_empty());
}

#[test]
fn a_compatible_but_still_behind_version_is_not_a_successful_menu_update() {
    let (_temp, chats, adapters) = setup(
        r#"rm "$CODEX_HOME/packages/standalone/current"
ln -s "$CODEX_HOME/packages/standalone/releases/0.173.0-test" "$CODEX_HOME/packages/standalone/current""#,
    );
    let check =
        chats.check_release(&adapters, "codex", |_| Some(r#"{"tag_name":"rust-v0.177.3"}"#.into())).unwrap();
    let result = chats.update_cli(&adapters, "codex", &check.plan_id.unwrap()).unwrap();
    assert_eq!(result.failure, Some(CliUpdateFailure::VerificationFailed));
    assert!(result.version.is_none());
}
