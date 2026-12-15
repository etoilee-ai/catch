//! Check the launch policy in a real child without mutating the parallel test runner's environment.

use std::collections::BTreeMap;
use std::path::Path;
use std::process::Command;

use catch_domain::HostEnv;
use catch_source::cli::executable_name;

const OPTIONS: &[(&str, &str)] = &[
    ("NODE_OPTIONS", "--require=unavailable-runtime-preload"),
    ("NODE_PATH", "/unavailable/global/modules"),
    ("BUN_OPTIONS", "--preload=unavailable-runtime-preload"),
    ("BUN_BE_BUN", "1"),
];
const USER_ENV: &[(&str, &str)] = &[
    ("HTTPS_PROXY", "http://proxy.example.invalid:8080"),
    ("NODE_EXTRA_CA_CERTS", "/custom/certificate.pem"),
    ("SSL_CERT_FILE", "/custom/roots.pem"),
    ("NODE_USE_SYSTEM_CA", "1"),
    ("NODE_USE_ENV_PROXY", "1"),
    ("ANTHROPIC_API_KEY", "synthetic-environment-token"),
    ("OPENAI_BASE_URL", "http://provider.example.invalid"),
];

fn file(path: &Path) {
    std::fs::write(path, "not executed").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
}

#[test]
fn normal_bundled_and_custom_launches_preserve_runtime_options() {
    let root = tempfile::tempdir().unwrap();
    let agents = root.path().join("agents");
    std::fs::create_dir(&agents).unwrap();
    for name in ["claude-agent-acp", "codex-node"] {
        file(&agents.join(executable_name(name)));
    }
    file(&agents.join("codex-acp.mjs"));
    let cli = root.path().join(executable_name("selected-cli"));
    let custom = root.path().join(executable_name("custom-adapter"));
    file(&cli);
    file(&custom);
    for agent_id in ["claude-code", "codex"] {
        for overridden in [false, true] {
            check_environment(root.path(), agent_id, overridden);
        }
    }
}

fn check_environment(root: &Path, agent_id: &str, overridden: bool) {
    let config_dir = root.join(format!("{agent_id} config"));
    let mut host = HostEnv {
        home: root.into(),
        vars: OPTIONS.iter().map(|(name, value)| ((*name).into(), (*value).into())).collect(),
    };
    let agent = if agent_id == "claude-code" {
        catch_adapter_claude_code::adapter(&host)
    } else {
        catch_adapter_codex::adapter(&host)
    };
    let mut launch = agent.setup.chat.unwrap();
    // CLI compatibility has its own tests; these executables stand in only for selection.
    launch.min_cli_version = None;
    host.vars.insert(
        agent.setup.cli.override_variable.into(),
        root.join(executable_name("selected-cli")).into_os_string(),
    );
    host.vars.insert(agent.setup.config_variable.into(), config_dir.as_os_str().to_owned());
    if overridden {
        host.vars.insert(
            launch.adapter_override.into(),
            root.join(executable_name("custom-adapter")).into_os_string(),
        );
    }
    let config = crate::test_support::cli_config(&host, root, &agent, &launch).unwrap();
    assert_eq!(config.fallback.is_some(), !overridden);
    let mut expected: BTreeMap<String, String> =
        USER_ENV.iter().chain(OPTIONS).map(|(key, value)| ((*key).into(), (*value).into())).collect();
    expected.insert(agent.setup.config_variable.into(), config_dir.to_string_lossy().into());
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "launch_env_tests::child_environment", "--nocapture"])
        .envs(USER_ENV.iter().chain(OPTIONS).copied())
        .envs(config.primary.environment())
        .env("CATCH_TEST_RUNTIME_ENV", serde_json::to_string(&expected).unwrap())
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{agent_id} custom={overridden}: {}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn child_environment() {
    let Ok(expected) = std::env::var("CATCH_TEST_RUNTIME_ENV") else { return };
    let expected: BTreeMap<String, String> = serde_json::from_str(&expected).unwrap();
    for (key, value) in expected {
        assert_eq!(std::env::var(&key).unwrap(), value, "launch policy for {key} (ADR-0006)");
    }
}

#[cfg(unix)]
#[test]
fn a_symlinked_cli_uses_the_same_node_for_maintenance_and_chat() {
    use std::os::unix::fs::symlink;
    let root = tempfile::tempdir().unwrap();
    let home = root.path();
    let launcher_dir = home.join("bin");
    let entry_dir = home.join("package/bin");
    let shadow_dir = home.join("shadow");
    for directory in [&launcher_dir, &entry_dir, &shadow_dir, &home.join("agents")] {
        std::fs::create_dir_all(directory).unwrap();
    }
    file(&home.join("agents/codex-node"));
    file(&home.join("agents/codex-acp.mjs"));
    let entry = entry_dir.join("codex.js");
    file(&entry);
    std::fs::write(&entry, "#!/usr/bin/env node\n").unwrap();
    let launcher = launcher_dir.join("codex");
    symlink(&entry, &launcher).unwrap();
    for (directory, name, version) in
        [(&entry_dir, "selected-node", "0.174.0"), (&shadow_dir, "shadow-node", "0.100.0")]
    {
        let node = directory.join("node");
        file(&node);
        std::fs::write(
            node,
            format!("#!/bin/sh\nif [ \"$2\" = --version ]; then echo 'codex-cli {version}'; else echo '{name}'; fi\n"),
        )
        .unwrap();
    }
    let host = HostEnv {
        home: home.into(),
        vars: [
            ("PATH".into(), std::env::join_paths([shadow_dir, "/usr/bin".into(), "/bin".into()]).unwrap()),
            ("AGENT_CLI_CODEX_PATH".into(), launcher.as_os_str().to_owned()),
        ]
        .into(),
    };
    let agent = catch_adapter_codex::adapter(&host);
    let chats = crate::Chats::new(host, home.into(), || {});
    let snapshot = chats.maintenance_snapshot(std::slice::from_ref(&agent)).unwrap();
    let options = catch_cli_maintenance::OperationOptions::default();
    let resolved = snapshot.client.resolve((&agent).into(), &options, None).unwrap();
    assert_eq!(resolved.node, Some(entry_dir.join("node").canonicalize().unwrap()));
    assert_eq!(snapshot.client.inspect((&agent).into(), &options).unwrap().version.to_string(), "0.174.0");
    let config = crate::launch::config(&snapshot, home, &agent, &agent.setup.chat.unwrap()).unwrap();
    let output = Command::new(launcher)
        .arg("test-runtime")
        .env_clear()
        .envs(config.primary.environment())
        .output()
        .unwrap();
    assert!(output.status.success(), "the selected CLI must start with its configured runtime");
    assert_eq!(
        String::from_utf8(output.stdout).unwrap().trim(),
        "selected-node",
        "chat must use the same Node as the maintenance probe, rather than a shadowing PATH runtime"
    );
}

#[cfg(unix)]
#[test]
fn a_cli_without_a_version_floor_still_rejects_known_launch_problems() {
    use std::os::unix::fs::PermissionsExt;
    for missing_runtime in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let home = root.path();
        std::fs::create_dir(home.join("agents")).unwrap();
        file(&home.join("agents/claude-agent-acp"));
        let cli = home.join("selected-cli");
        let interpreter = if missing_runtime { home.join("missing/node") } else { "/bin/sh".into() };
        std::fs::write(&cli, format!("#!{}\n", interpreter.display())).unwrap();
        let mode = if missing_runtime { 0o755 } else { 0o644 };
        std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(mode)).unwrap();
        let host = HostEnv {
            home: home.into(),
            vars: [("AGENT_CLI_CLAUDE_PATH".into(), cli.as_os_str().to_owned())].into(),
        };
        let agent = catch_adapter_claude_code::adapter(&host);
        let launch = agent.setup.chat.unwrap();
        assert!(launch.min_cli_version.is_none());
        let result = crate::test_support::cli_config(&host, home, &agent, &launch);
        assert!(result.is_err(), "a known bad launcher must not be offered as available: {result:?}");
        let reason = serde_json::json!({
            "code": "cli_launch",
            "path": cli.to_string_lossy(),
            "problem": if missing_runtime { "missing_runtime" } else { "not_executable" },
        });
        let wire = serde_json::to_value(result.unwrap_err().classify().unwrap()).unwrap();
        assert_eq!(wire, serde_json::json!({"kind": "chat_setup", "reason": reason}));
        let chats = crate::Chats::new(host, home.into(), || {});
        let capabilities = chats.capabilities(&[agent]);
        let capability = &capabilities[0];
        assert!(!capability.available);
        assert!(capability.reason.is_none());
        assert!(capability.setup_issue.is_none(), "a broken launcher must not trigger first installation");
        assert_eq!(serde_json::to_value(&capability.setup_failure).unwrap(), reason);
    }
}

#[test]
fn bundled_cli_version_probe_uses_the_same_runtime_policy() {
    let root = tempfile::tempdir().unwrap();
    let agents = root.path().join("agents");
    std::fs::create_dir(&agents).unwrap();
    file(&agents.join(executable_name("codex-node")));
    file(&agents.join("codex-acp.mjs"));
    #[cfg(unix)]
    let (name, script) = (
        "version-cli",
        "#!/bin/sh\ncase \"$NODE_OPTIONS\" in --use-openssl-ca|--experimental-vm-modules|'') ;; --require=banner) printf 'preload banner\\n';; --require=old-version) printf 'codex-cli 0.100.0\\n'; exit 0;; *) exit 1;; esac\n[ -z \"$NODE_PATH\" ] || exit 1\nprintf 'codex-cli 0.174.0\\n'\n",
    );
    #[cfg(windows)]
    let (name, script) = (
        "version-cli.cmd",
        "@echo off\r\nif \"%NODE_OPTIONS%\"==\"--require=banner\" echo preload banner\r\nif \"%NODE_OPTIONS%\"==\"--require=old-version\" (echo codex-cli 0.100.0& exit /b 0)\r\nif not \"%NODE_OPTIONS%\"==\"--use-openssl-ca\" if not \"%NODE_OPTIONS%\"==\"--experimental-vm-modules\" if not \"%NODE_OPTIONS%\"==\"--require=banner\" if defined NODE_OPTIONS exit /b 1\r\nif defined NODE_PATH exit /b 1\r\necho codex-cli 0.174.0\r\n",
    );
    file(&root.path().join(name));
    std::fs::write(root.path().join(name), script).unwrap();
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "launch_env_tests::version_probe_child", "--nocapture"])
        .envs(OPTIONS.iter().copied())
        .env("CATCH_TEST_RUNTIME_VERSION_PROBE", root.path())
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn version_probe_child() {
    let Ok(root) = std::env::var("CATCH_TEST_RUNTIME_VERSION_PROBE") else { return };
    let root = Path::new(&root);
    let cli = root.join(if cfg!(windows) { "version-cli.cmd" } else { "version-cli" });
    let mut host = HostEnv {
        home: root.into(),
        vars: [
            ("CATCH_CODEX_PATH".into(), cli.as_os_str().to_owned()),
            ("NODE_OPTIONS".into(), "--use-openssl-ca --require=unavailable-preload".into()),
        ]
        .into(),
    };
    let agent = catch_adapter_codex::adapter(&host);
    let config = crate::test_support::cli_config(&host, root, &agent, &agent.setup.chat.unwrap()).unwrap();
    assert_eq!(config.primary.environment()["NODE_OPTIONS"], "--use-openssl-ca");
    assert!(config.fallback.is_none(), "the compatibility probe already selected isolation");
    host.vars.insert("NODE_OPTIONS".into(), "--experimental-vm-modules".into());
    let config = crate::test_support::cli_config(&host, root, &agent, &agent.setup.chat.unwrap()).unwrap();
    assert_eq!(config.primary.environment()["NODE_OPTIONS"], "--experimental-vm-modules");
    assert!(config.fallback.is_some(), "a working compatibility probe does not select isolation");
    host.vars.insert("NODE_OPTIONS".into(), "--require=banner".into());
    let config = crate::test_support::cli_config(&host, root, &agent, &agent.setup.chat.unwrap()).unwrap();
    assert_eq!(config.primary.environment()["NODE_OPTIONS"], "");
    assert!(config.fallback.is_none(), "a contaminated version response selects the isolated probe");
    host.vars.insert("NODE_OPTIONS".into(), "--require=old-version".into());
    assert!(matches!(
        crate::test_support::cli_config(&host, root, &agent, &agent.setup.chat.unwrap()),
        Err(crate::ChatError::Setup(catch_domain::ChatSetupFailure::OldCli { .. }))
    ));
    // Explicit CLI maintenance still checks the installed CLI's ordinary environment.
    host.vars.insert("NODE_OPTIONS".into(), std::env::var_os("NODE_OPTIONS").unwrap());
    let chats = crate::Chats::new(host, root.into(), || {});
    let snapshot = chats.maintenance_snapshot(std::slice::from_ref(&agent)).unwrap();
    let error = snapshot.client.inspect((&agent).into(), &Default::default()).unwrap_err();
    assert!(matches!(
        error.root(),
        catch_cli_maintenance::Error::Probe(catch_cli_maintenance::CliProbeError::VersionExited { .. })
    ));
}

#[test]
fn certificate_options_are_preserved_alongside_preload_isolation() {
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir(root.path().join("agents")).unwrap();
    file(&root.path().join("agents").join(executable_name("claude-agent-acp")));
    file(&root.path().join(executable_name("selected-cli")));
    let root = root.path();
    let cli = root.join(executable_name("selected-cli"));
    let host = HostEnv {
        home: root.into(),
        vars: [
            ("CATCH_CLAUDE_PATH".into(), cli.as_os_str().to_owned()),
            ("NODE_OPTIONS".into(), "--use-openssl-ca --require=unavailable-preload --use-env-proxy".into()),
        ]
        .into(),
    };
    let agent = catch_adapter_claude_code::adapter(&host);
    let config = crate::test_support::cli_config(&host, root, &agent, &agent.setup.chat.unwrap()).unwrap();
    assert_eq!(
        config.fallback.as_ref().unwrap().environment()["NODE_OPTIONS"],
        "--use-openssl-ca --use-env-proxy"
    );
    let mut expected: BTreeMap<String, String> =
        USER_ENV.iter().map(|(key, value)| ((*key).into(), (*value).into())).collect();
    expected.insert(
        "NODE_OPTIONS".into(),
        "--use-openssl-ca --require=unavailable-preload --use-env-proxy".into(),
    );
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "launch_env_tests::child_environment", "--nocapture"])
        .envs(USER_ENV.iter().chain(OPTIONS).copied())
        .envs(config.primary.environment())
        .env("CATCH_TEST_RUNTIME_ENV", serde_json::to_string(&expected).unwrap())
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn startup_probe_keeps_home_configuration_and_native_wrapper_environment_on_retry() {
    let root = tempfile::tempdir().unwrap();
    let home = root.path();
    let configuration = home.join("private-agent-configuration");
    std::fs::create_dir(home.join("agents")).unwrap();
    file(&home.join("agents/codex-acp.mjs"));
    file(&home.join("agents").join(executable_name("codex-node")));
    #[cfg(unix)]
    let (name, script) = (
        "version-cli",
        "#!/bin/sh\n[ -n \"$HOME\" ] && [ \"$HOME\" = \"$REQUIRED_HOME\" ] || exit 11\n[ -n \"$CODEX_HOME\" ] && [ \"$CODEX_HOME\" = \"$REQUIRED_CONFIGURATION\" ] || exit 12\n[ \"$WRAPPER_REQUIRED\" = kept ] || exit 13\n[ \"$NODE_OPTIONS\" != --require=unavailable-preload ] || exit 14\nprintf '%s' \"$NATIVE_VALUE\" > \"$NATIVE_RECORD\"\nprintf 'codex-cli 0.174.0\\n'\n",
    );
    #[cfg(windows)]
    let (name, script) = (
        "version-cli.cmd",
        "@echo off\r\nif not defined HOME exit /b 11\r\nif not \"%HOME%\"==\"%REQUIRED_HOME%\" exit /b 11\r\nif not defined CODEX_HOME exit /b 12\r\nif not \"%CODEX_HOME%\"==\"%REQUIRED_CONFIGURATION%\" exit /b 12\r\nif not \"%WRAPPER_REQUIRED%\"==\"kept\" exit /b 13\r\nif not defined SYSTEMROOT exit /b 15\r\nif not defined COMSPEC exit /b 15\r\nif \"%NODE_OPTIONS%\"==\"--require=unavailable-preload\" exit /b 14\r\necho codex-cli 0.174.0\r\n",
    );
    let cli = home.join(name);
    file(&cli);
    std::fs::write(&cli, script).unwrap();
    let mut host = HostEnv {
        home: home.into(),
        vars: [
            ("HOME".into(), home.as_os_str().to_owned()),
            ("REQUIRED_HOME".into(), home.as_os_str().to_owned()),
            ("CODEX_HOME".into(), configuration.as_os_str().to_owned()),
            ("REQUIRED_CONFIGURATION".into(), configuration.as_os_str().to_owned()),
            ("CATCH_CODEX_PATH".into(), cli.into_os_string()),
            ("WRAPPER_REQUIRED".into(), "kept".into()),
            ("NODE_OPTIONS".into(), "--require=unavailable-preload".into()),
        ]
        .into(),
    };
    #[cfg(windows)]
    for key in ["SYSTEMROOT", "COMSPEC"] {
        host.vars.insert(key.into(), std::env::var_os(key).unwrap());
    }
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStringExt;
        host.vars.insert("NATIVE_VALUE".into(), std::ffi::OsString::from_vec(vec![0xff]));
        host.vars.insert("NATIVE_RECORD".into(), home.join("native-value").into_os_string());
    }
    let agent = catch_adapter_codex::adapter(&host);
    let chats = crate::Chats::new(host, home.into(), || {});
    let snapshot = chats.maintenance_snapshot(std::slice::from_ref(&agent)).unwrap();
    let config = crate::launch::config(&snapshot, home, &agent, &agent.setup.chat.unwrap())
        .expect("startup and its isolated retry must retain the full native host environment");
    assert_eq!(config.primary.environment()["NODE_OPTIONS"], "");
    assert!(config.fallback.is_none(), "only runtime controls differ on the confirmed retry");
    #[cfg(unix)]
    assert_eq!(std::fs::read(home.join("native-value")).unwrap(), vec![0xff]);
    snapshot.client.request_shutdown();
    assert!(
        matches!(
            crate::launch::config(&snapshot, home, &agent, &agent.setup.chat.unwrap()),
            Err(crate::ChatError::Shutdown(catch_domain::shutdown::ShutdownError::Stopping))
        ),
        "a derived startup probe must share the original client's admission scope"
    );
}
