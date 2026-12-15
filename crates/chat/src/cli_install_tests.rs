#![cfg(unix)]
use crate::Chats;
use catch_domain::{CliInstallFailure, HostEnv};
use std::{os::unix::fs::PermissionsExt, sync::Arc, time::Duration};

#[test]
fn login_is_owned_cancellable_and_blocks_duplicate_maintenance_until_cleanup() {
    let temp = tempfile::tempdir().unwrap();
    let bin = temp.path().join(".local/bin");
    std::fs::create_dir_all(&bin).unwrap();
    let cli = bin.join("codex");
    std::fs::write(&cli, "#!/bin/sh\ncase \"$1 $2\" in\n'--version ') echo 'codex-cli 0.174.0';;\n'login status') echo 'Not logged in' >&2; exit 1;;\nlogin*) touch started; sleep 30 & wait;;\nesac\n").unwrap();
    std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o700)).unwrap();
    let host = HostEnv { home: temp.path().into(), vars: [("PATH".into(), "/usr/bin:/bin".into())].into() };
    let mut adapter = catch_adapter_codex::adapter(&host);
    let launch = adapter.setup.chat.as_mut().unwrap();
    // Signing in to an installed CLI is independent of first-install support.
    launch.cli_update.as_mut().unwrap().first_install = None;
    let adapters = Arc::new(vec![adapter]);
    let chats = Arc::new(Chats::new(host, temp.path().into(), || {}));

    let worker = {
        let chats = chats.clone();
        let adapters = adapters.clone();
        std::thread::spawn(move || chats.install_cli(&adapters, "codex", true).unwrap())
    };
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while !temp.path().join("started").exists() {
        assert!(std::time::Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(10));
    }
    let active = chats.cli_install_plan(&adapters, "codex").unwrap();
    let wire = serde_json::to_value(&active).unwrap();
    assert_eq!(wire["phase"], "signing_in");
    assert_eq!(wire["action"], "ready");
    assert!(wire.get("plan").is_none(), "the public install fields stay flat on the wire");
    assert_eq!(chats.install_cli(&adapters, "codex", false).unwrap().failure, Some(CliInstallFailure::Busy));
    assert!(!chats.cancel_cli_install("codex", "stale-operation"));
    assert!(chats.cancel_cli_install("codex", active.operation.as_ref().unwrap()));
    assert_eq!(worker.join().unwrap().failure, Some(CliInstallFailure::Cancelled));
    assert!(!chats.cancel_cli_install("codex", active.operation.as_ref().unwrap()));
    chats.request_shutdown().wait(std::time::Instant::now()).unwrap();
}
