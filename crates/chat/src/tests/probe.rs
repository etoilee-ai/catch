use super::*;

#[cfg(unix)]
#[test]
fn a_codex_version_probe_stays_outside_the_lock_and_skips_a_full_chat_list() {
    use std::os::unix::fs::PermissionsExt;
    use std::time::Instant;

    let dir = tempfile::tempdir().unwrap();
    let agents = dir.path().join("agents");
    std::fs::create_dir(&agents).unwrap();
    for name in ["codex-node", "codex-acp.mjs"] {
        std::fs::write(agents.join(name), "not executed").unwrap();
    }
    let cli = dir.path().join("codex");
    // Hold the probe until the test has tried to acquire the chat lock.
    std::fs::write(
        &cli,
        r#"#!/bin/sh
dir=${0%/*}
: > "$dir/probe"
while [ ! -f "$dir/release" ]; do sleep 0.01; done
printf 'codex-cli 0.118.0
'
"#,
    )
    .unwrap();
    std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
    let host = HostEnv {
        home: dir.path().to_path_buf(),
        vars: [("CATCH_CODEX_PATH".into(), cli.to_str().unwrap().into())].into(),
    };
    let (chats, adapters) = crate::test_support::chats(host, dir.path());
    let cwd = dir.path().to_str().unwrap();
    std::thread::scope(|scope| {
        let opening = scope.spawn(|| chats.start(&adapters, "codex", cwd, None, None, None));
        let started = dir.path().join("probe");
        let deadline = Instant::now() + Duration::from_secs(2);
        while !started.is_file() && !opening.is_finished() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        let proceeded = started.is_file() && chats.slots.try_lock().is_ok();
        std::fs::write(dir.path().join("release"), "").unwrap();
        assert!(opening.join().unwrap().unwrap_err().to_string().contains("0.118.0 is too old"));
        assert!(proceeded, "the session list must stay accessible during the version check");
    });

    let probe = dir.path().join("probe");
    std::fs::remove_file(&probe).unwrap();
    let (_, live, _receive, _) = setup(Some("existing"));
    let (control, _receive) = mpsc::unbounded_channel();
    chats
        .slots
        .lock()
        .unwrap()
        .extend((0..8).map(|i| (i.to_string(), Slot { live: live.clone(), control: control.clone() })));
    assert_eq!(
        chats.start(&adapters, "claude-code", cwd, Some("existing".into()), None, None).unwrap().runtime_id,
        "runtime-1"
    );
    assert!(
        chats.start(&adapters, "codex", cwd, None, None, None).unwrap_err().to_string().contains("8 maximum")
    );
    assert!(!probe.exists(), "a full chat list must reject a new conversation before probing Codex");
}
