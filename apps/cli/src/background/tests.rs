use super::*;
fn collect(
    data: &Path,
    host: &catch_domain::HostEnv,
    installed: impl Fn() -> bool + Send + Sync + 'static,
) -> anyhow::Result<()> {
    super::collect(data, host, installed, |_, _| Ok(()))
}
fn copy_tree(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let target = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_tree(&entry.path(), &target);
        } else {
            std::fs::copy(entry.path(), target).unwrap();
        }
    }
}
fn profile() -> (tempfile::TempDir, catch_domain::HostEnv) {
    let root = tempfile::tempdir().unwrap();
    let host = catch_domain::HostEnv { home: root.path().canonicalize().unwrap(), vars: Default::default() };
    let sources: std::collections::BTreeMap<_, _> = catch_registry::adapters(&host)
        .into_iter()
        .map(|adapter| (adapter.id.0, adapter.setup.config_path(&host)))
        .collect();
    std::fs::write(
        root.path().join("background-archive.json"),
        serde_json::to_vec(&serde_json::json!({"enabled": true, "source_snapshot": {"version": 1, "directories": sources, "cwd": host.home}})).unwrap(),
    )
    .unwrap();
    (root, host)
}
#[test]
fn a_busy_writer_is_a_successful_skip_and_does_not_claim_the_desktop() {
    let (root, host) = profile();
    let writer = Writer::open(root.path()).unwrap();
    collect(root.path(), &host, || true).unwrap();
    let catch_engine::instance::Launch::First(app) = catch_engine::instance::claim(root.path()).unwrap()
    else {
        panic!("a helper is not a desktop instance")
    };
    assert!(matches!(Writer::open(root.path()), Err(StoreError::Locked(_))));
    drop(writer);
    let writer = Writer::open(root.path()).unwrap();
    drop((writer, app));
}
#[test]
fn missing_profile_disabled_setting_and_removed_app_do_not_sync() {
    let (root, host) = profile();
    collect(root.path(), &host, || true).unwrap();
    assert!(!root.path().join("archive.db").exists());
    drop(Writer::open(root.path()).unwrap());
    collect(root.path(), &host, || false).unwrap();
    std::fs::write(root.path().join("background-archive.json"), r#"{"enabled":false}"#).unwrap();
    collect(root.path(), &host, || true).unwrap();
    assert!(root.path().join("archive.db").exists());
}
#[cfg(unix)]
#[test]
fn guarded_collection_archives_records_and_retains_freshness_when_a_source_is_skipped() {
    let (root, host) = profile();
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures");
    copy_tree(&fixtures.join("claude-code/2.1.328"), &host.home.join(".claude"));
    copy_tree(&fixtures.join("codex/0.170.0"), &host.home.join(".codex"));
    drop(Writer::open(root.path()).unwrap());
    collect(root.path(), &host, || true).unwrap();
    let reader = catch_store::Reader::open(root.path()).unwrap();
    let counts = reader.source_counts().unwrap();
    for agent in ["claude-code", "codex"] {
        assert!(counts.iter().any(|source| source.agent.as_str() == agent && source.files > 0));
    }
    let complete = reader.complete_reads().unwrap();
    assert!(complete.is_empty(), "archive-only reads never claim foreground completeness");
    drop(reader);
    std::fs::create_dir_all(host.home.join("Documents")).unwrap();
    for source in [".claude/projects/blocked", ".codex/sessions/blocked"] {
        std::os::unix::fs::symlink(host.home.join("Documents"), host.home.join(source)).unwrap();
    }
    collect(root.path(), &host, || true).unwrap();
    let reader = catch_store::Reader::open(root.path()).unwrap();
    assert_eq!(reader.complete_reads().unwrap(), complete);
    for before in counts {
        assert_eq!(
            reader
                .source_counts()
                .unwrap()
                .into_iter()
                .find(|source| source.agent == before.agent)
                .unwrap()
                .files,
            before.files
        );
    }
}
#[cfg(unix)]
#[test]
fn desktop_roots_saved_overrides_and_reset_select_the_same_source() {
    let (root, host) = profile();
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/codex/0.170.0");
    let environment = host.home.join("custom-codex");
    let explicit = host.home.join("chosen-codex");
    copy_tree(&fixture, &environment);
    copy_tree(&fixture, &explicit);
    copy_tree(&fixture, &host.home.join(".codex"));
    let mut sources = source_snapshot(root.path()).unwrap().unwrap().directories;
    sources.insert("codex".into(), environment.to_string_lossy().into_owned());
    std::fs::write(
        root.path().join("background-archive.json"),
        serde_json::to_vec(&serde_json::json!({"enabled": true, "source_snapshot": {"version": 1, "directories": sources, "cwd": host.home}})).unwrap(),
    )
    .unwrap();
    let mut store = Writer::open(root.path()).unwrap();
    store.set_source_directory("codex", Some(explicit.to_str().unwrap())).unwrap();
    store.record_complete_reads(["codex"], 123).unwrap();
    drop(store);
    collect(root.path(), &host, || true).unwrap();
    let mut store = Writer::open(root.path()).unwrap();
    let before = store
        .reader()
        .source_counts()
        .unwrap()
        .into_iter()
        .find(|s| s.agent.as_str() == "codex")
        .unwrap()
        .files;
    let complete = store.reader().complete_reads().unwrap();
    assert!(before > 0);
    let relative =
        "sessions/2026/11/20/rollout-2026-11-20T08-28-47-01a1f812-8d57-7393-87df-7cfc4fefbfb3.jsonl";
    let contains = |base: &Path| {
        store
            .reader()
            .file(catch_store::FileKey { agent: "codex", path: &base.join(relative).to_string_lossy() })
            .unwrap()
            .is_some()
    };
    assert!(contains(&explicit));
    assert!(!contains(&environment));
    assert!(!contains(&host.home.join(".codex")));

    store.set_source_directory("codex", None).unwrap();
    drop(store);
    collect(root.path(), &host, || true).unwrap();
    let store = Writer::open(root.path()).unwrap();
    assert_eq!(
        store
            .reader()
            .source_counts()
            .unwrap()
            .into_iter()
            .find(|s| s.agent.as_str() == "codex")
            .unwrap()
            .files,
        before * 2
    );
    assert_eq!(store.reader().complete_reads().unwrap(), complete);
    // Removing both selected roots must not fall back to the populated default directory.
    std::fs::remove_dir_all(environment).unwrap();
    std::fs::remove_dir_all(explicit).unwrap();
    drop(store);
    collect(root.path(), &host, || true).unwrap();
    let reader = catch_store::Reader::open(root.path()).unwrap();
    assert_eq!(
        reader.source_counts().unwrap().into_iter().find(|s| s.agent.as_str() == "codex").unwrap().files,
        before * 2
    );
}

#[test]
fn revoked_policy_reaches_discovery_and_the_codex_title_index() {
    let (_root, host) = profile();
    for mut adapter in catch_registry::adapters(&host) {
        assert!(adapter.reader.restrict_background(catch_source::files::SourceFiles::background(
            &host.home,
            None,
            Arc::new(|| false)
        )));
        let found = adapter.reader.discover();
        assert!(!found.failures.is_empty());
        assert!(found.failures.iter().all(|(_, error)| error.kind() == std::io::ErrorKind::Interrupted));
        if adapter.id.as_str() == "codex" {
            assert_eq!(adapter.reader.session_titles().failures[0].1.kind(), std::io::ErrorKind::Interrupted);
        }
    }
}
#[cfg(unix)]
#[test]
fn revocation_during_discovery_is_latched_and_archives_nothing() {
    use std::sync::atomic::AtomicUsize;
    let (root, host) = profile();
    copy_tree(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/codex/0.170.0"),
        &host.home.join(".codex"),
    );
    drop(Writer::open(root.path()).unwrap());
    let calls = Arc::new(AtomicUsize::new(0));
    let observed = calls.clone();
    collect(root.path(), &host, move || observed.fetch_add(1, Ordering::Relaxed) != 3).unwrap();
    assert_eq!(calls.load(Ordering::Relaxed), 4, "revocation cannot be undone during the same pass");
    let reader = catch_store::Reader::open(root.path()).unwrap();
    assert!(reader.source_counts().unwrap().iter().all(|source| source.files == 0));
    assert!(reader.complete_reads().unwrap().is_empty());
}

#[cfg(unix)]
#[test]
fn missing_partial_and_malformed_snapshots_never_fall_back_to_default_sources() {
    let (root, host) = profile();
    copy_tree(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/codex/0.170.0"),
        &host.home.join(".codex"),
    );
    drop(Writer::open(root.path()).unwrap());
    for preference in [
        r#"{"enabled":true}"#,
        r#"{"enabled":true,"sources":{}}"#,
        r#"{"enabled":true,"source_snapshot":{"version":1,"directories":{},"cwd":null}}"#,
        "broken",
    ] {
        std::fs::write(root.path().join("background-archive.json"), preference).unwrap();
        assert_eq!(collect(root.path(), &host, || true).is_err(), preference == "broken");
        let reader = catch_store::Reader::open(root.path()).unwrap();
        assert!(reader.source_counts().unwrap().iter().all(|source| source.files == 0));
    }
}

#[cfg(unix)]
#[path = "identity.rs"]
mod identity;

#[cfg(unix)]
#[path = "moves.rs"]
mod moves;
