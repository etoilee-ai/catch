//! Title-only source changes must flow through the same sync as conversation records.
use std::path::PathBuf;
use std::process::Command;

use catch_store::Reader;

const SESSION: &str = "00000000-0000-4000-8000-000000000001";

#[test]
fn sync_backfills_codex_titles_without_rereading_the_conversation() {
    let Env { home, data, codex } = Env::new();
    let sync = || {
        let output = Command::new(env!("CARGO_BIN_EXE_catch"))
            .arg("sync")
            .env("HOME", home.path())
            .env("USERPROFILE", home.path())
            .env("CODEX_HOME", &codex)
            .env("CLAUDE_CONFIG_DIR", home.path().join(".claude"))
            .env("CATCH_DATA_DIR", data.path())
            .output()
            .unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        String::from_utf8(output.stdout).unwrap()
    };
    sync();
    let before = Reader::open(data.path()).unwrap().session("codex", SESSION).unwrap().unwrap();
    assert!(before.source_title.is_none());
    std::fs::write(codex.join("session_index.jsonl"), format!(
        "{{\"id\":\"{SESSION}\",\"thread_name\":\"Release preview\",\"updated_at\":\"2026-11-26T03:13:15Z\"}}\n"
    )).unwrap();
    let report = sync();
    assert!(report.starts_with("read 0 of 1 session files"), "{report}");
    let reader = Reader::open(data.path()).unwrap();
    let after = reader.session("codex", SESSION).unwrap().unwrap();
    assert_eq!(after.source_title.as_deref(), Some("Release preview"));
    assert_eq!((after.turn_count, after.updated_at), (before.turn_count, before.updated_at));
    drop(reader);
}

struct Env {
    home: tempfile::TempDir,
    data: tempfile::TempDir,
    codex: PathBuf,
}

impl Env {
    fn new() -> Self {
        let home = tempfile::tempdir().expect("isolated test directory");
        let data = tempfile::tempdir().expect("isolated test directory");
        let codex = home.path().join(".codex");
        let fixture = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/codex/0.171.0-alpha.13/sessions/2026/11/23");
        let sessions = codex.join("sessions/2026/11/23");
        std::fs::create_dir_all(&sessions).expect("create isolated sessions");
        // Use the recorded main conversation, excluding its separate child thread.
        for entry in std::fs::read_dir(fixture).expect("recorded fixture directory") {
            let path = entry.expect("fixture entry").path();
            if path.to_string_lossy().ends_with("000000000001.jsonl") {
                std::fs::copy(&path, sessions.join(path.file_name().expect("fixture filename")))
                    .expect("copy recorded fixture");
            }
        }
        Self { home, data, codex }
    }
}
