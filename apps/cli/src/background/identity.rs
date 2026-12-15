//! Relative archive identities survive foreground/background transitions without changing cwd.
use super::*;
use std::io::Write;
use std::process::Command;

const ROOT: &str = "CATCH_TEST_BACKGROUND_IDENTITY_ROOT";
const SESSION: &str = "00000000-0000-4000-8000-000000000001";
const CODEX: &str =
    ".codex-work/sessions/2026/12/09/rollout-2026-12-09T12-00-00-00000000-0000-4000-8000-000000000001.jsonl";
const CLAUDE: &str = ".claude-work/projects/test/session.jsonl";

#[test]
fn foreground_child() {
    let Some(root) = std::env::var_os(ROOT) else { return };
    let home = std::path::PathBuf::from(root);
    let data = home.join("data");
    let host = catch_domain::HostEnv { home, vars: Default::default() };
    if std::env::var("CATCH_TEST_BACKGROUND_IDENTITY_MODE").as_deref() == Ok("background") {
        collect(&data, &host, || true).unwrap();
    } else {
        let sources = source_snapshot(&data).unwrap().unwrap();
        let baseline = catch_registry::configured_host(&host, &sources.directories);
        let store = Writer::open(&data).unwrap();
        let (configured, adapters) =
            catch_registry::configured_adapters(&baseline, &store.reader().source_directories().unwrap());
        let mut engine = catch_engine::Engine::new(store, adapters, configured);
        engine.sync().unwrap();
    }
}

fn sync(home: &Path, background: bool) {
    let cwd = if background { home.join("other-cwd") } else { home.to_path_buf() };
    let result = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "tests::identity::foreground_child", "--nocapture"])
        .env(ROOT, home)
        .env("CATCH_TEST_DENIED_SOURCE_DIR", home.join("other-cwd"))
        .env("CATCH_TEST_BACKGROUND_IDENTITY_MODE", if background { "background" } else { "foreground" })
        .current_dir(cwd)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&result.stdout),
        String::from_utf8_lossy(&result.stderr)
    );
    assert!(String::from_utf8_lossy(&result.stdout).contains("1 passed"), "{result:?}");
}

fn append(home: &Path, turn: u32) {
    let timestamp = format!("2026-12-09T12:00:0{turn}Z");
    let text = format!("Identity regression turn {turn}");
    for (path, row) in [
        (
            CODEX,
            serde_json::json!({"type":"event_msg","timestamp":timestamp,"payload":{"type":"user_message","message":text}}),
        ),
        (
            CLAUDE,
            serde_json::json!({"type":"user","sessionId":SESSION,"uuid":format!("message-{turn}"),"timestamp":timestamp,"cwd":home,"message":{"role":"user","content":text}}),
        ),
    ] {
        let mut file = std::fs::OpenOptions::new().create(true).append(true).open(home.join(path)).unwrap();
        writeln!(file, "{row}").unwrap();
    }
}

#[test]
fn relative_environment_and_saved_overrides_keep_file_ids_cursors_and_message_counts() {
    for saved_override in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let home = root.path().canonicalize().unwrap();
        let data = home.join("data");
        std::fs::create_dir_all(home.join("other-cwd")).unwrap();
        for path in [CODEX, CLAUDE] {
            std::fs::create_dir_all(home.join(path).parent().unwrap()).unwrap();
        }
        std::fs::write(
            home.join(CODEX),
            format!(
                "{}\n",
                serde_json::json!({
                    "type":"session_meta","timestamp":"2026-12-09T12:00:00Z",
                    "payload":{"id":SESSION,"cwd":home,"source":"cli"}
                })
            ),
        )
        .unwrap();
        let mut store = Writer::open(&data).unwrap();
        let mut directories = std::collections::BTreeMap::new();
        for (agent, relative) in [("codex", ".codex-work"), ("claude-code", ".claude-work")] {
            directories.insert(
                agent,
                if saved_override {
                    home.join("unused").to_string_lossy().into_owned()
                } else {
                    relative.into()
                },
            );
            if saved_override {
                store.set_source_directory(agent, Some(relative)).unwrap();
            }
        }
        std::fs::write(
            data.join("background-archive.json"),
            serde_json::to_vec(&serde_json::json!({
                "enabled":true,"source_snapshot":{"version":1,"directories":directories,"cwd":home}
            }))
            .unwrap(),
        )
        .unwrap();
        drop(store);
        let mut original = std::collections::BTreeMap::new();
        for turn in 1..=3 {
            append(&home, turn);
            sync(&home, turn == 2);
            let reader = catch_store::Reader::open(&data).unwrap();
            for (agent, path) in [("codex", CODEX), ("claude-code", CLAUDE)] {
                let state = reader.file(catch_store::FileKey { agent, path }).unwrap().unwrap();
                assert_eq!(state.id, *original.entry(agent).or_insert(state.id));
                assert_eq!(state.record_count, u64::from(turn) + u64::from(agent == "codex"));
                assert_eq!(state.cursor.offset, std::fs::metadata(home.join(path)).unwrap().len());
                assert!(
                    reader
                        .file(catch_store::FileKey { agent, path: &home.join(path).to_string_lossy() })
                        .unwrap()
                        .is_none()
                );
                assert_eq!(reader.session_files(agent, SESSION).unwrap().len(), 1);
                assert_eq!(reader.main_thread_messages(agent, SESSION).unwrap().len(), turn as usize);
                assert_eq!(reader.session(agent, SESSION).unwrap().unwrap().turn_count, turn);
            }
        }
        let before = catch_store::Reader::open(&data)
            .unwrap()
            .file(catch_store::FileKey { agent: "codex", path: CODEX })
            .unwrap();
        sync(&home, true);
        let after = catch_store::Reader::open(&data)
            .unwrap()
            .file(catch_store::FileKey { agent: "codex", path: CODEX })
            .unwrap();
        assert_eq!(before, after, "an unchanged scheduled pass must retain the cursor and archive version");
        move_to_archive(&home, &before.unwrap());
    }
}

#[cfg(test)]
fn move_to_archive(home: &Path, before: &catch_store::FileState) {
    let destination = Path::new(".codex-work/archived_sessions").join(Path::new(CODEX).file_name().unwrap());
    std::fs::create_dir_all(home.join(destination.parent().unwrap())).unwrap();
    std::fs::rename(home.join(CODEX), home.join(&destination)).unwrap();
    sync(home, true);
    let reader = catch_store::Reader::open(&home.join("data")).unwrap();
    assert!(reader.file(catch_store::FileKey { agent: "codex", path: CODEX }).unwrap().is_none());
    let after = reader
        .file(catch_store::FileKey { agent: "codex", path: &destination.to_string_lossy() })
        .unwrap()
        .unwrap();
    assert_eq!(after.id, before.id);
    assert_eq!(after.cursor, before.cursor);
    assert_eq!(after.record_count, before.record_count);
    assert!(after.archived);
    assert_eq!(reader.session_files("codex", SESSION).unwrap().len(), 1);
    drop(reader);
    retain_quarantined_source(home, &destination);
}

#[cfg(test)]
fn retain_quarantined_source(home: &Path, path: &Path) {
    use catch_store::{FileKey, QuarantineReason, QuarantineStage};
    let metadata = std::fs::metadata(home.join(path)).unwrap();
    let generation = format!("{:?}:{:?}", metadata.modified().ok(), Some(metadata.len()));
    let key = FileKey { agent: "codex", path: &path.to_string_lossy() };
    let mut store = Writer::open(&home.join("data")).unwrap();
    store.quarantine_file(key, QuarantineStage::Source, &generation, QuarantineReason::InvalidData).unwrap();
    drop(store);
    sync(home, true);
    let reader = catch_store::Reader::open(&home.join("data")).unwrap();
    let quarantine = reader.file_quarantine(key, QuarantineStage::Source).unwrap().unwrap();
    assert_eq!(quarantine.generation, generation);
    assert_eq!(quarantine.reason, QuarantineReason::InvalidData);
}
