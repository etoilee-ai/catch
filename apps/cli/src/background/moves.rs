//! A policy refusal must not turn a known source move into a second archive identity.
use super::*;
use catch_store::FileKey;

fn write_session(path: &Path, id: &str, home: &Path) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let meta = serde_json::json!({"type":"session_meta","timestamp":"2026-12-09T12:00:00Z",
        "payload":{"id":id,"cwd":home,"source":"cli"}});
    let prompt = serde_json::json!({"type":"event_msg","timestamp":"2026-12-09T12:00:01Z",
        "payload":{"type":"user_message","message":"Archive move regression"}});
    std::fs::write(path, format!("{meta}\n{prompt}\n")).unwrap();
}

fn foreground(data: &Path, host: &catch_domain::HostEnv) {
    let store = Writer::open(data).unwrap();
    let mut engine = catch_engine::Engine::new(store, catch_registry::adapters(host), host.clone());
    assert!(engine.sync().unwrap().failures.is_empty());
}

#[test]
fn inaccessible_known_move_waits_for_foreground_but_new_sessions_still_import() {
    let (root, host) = profile();
    let name = "rollout-2026-12-09T12-00-00-00000000-0000-4000-8000-000000000001.jsonl";
    let source = host.home.join(".codex/sessions/2026/12/09").join(name);
    let destination = host.home.join(".codex/archived_sessions").join(name);
    std::fs::create_dir_all(host.home.join(".codex")).unwrap();
    std::fs::create_dir_all(host.home.join("linked-sessions")).unwrap();
    std::os::unix::fs::symlink(host.home.join("linked-sessions"), host.home.join(".codex/sessions")).unwrap();
    write_session(&source, "moved", &host.home);
    foreground(root.path(), &host);
    let state = || {
        let reader = catch_store::Reader::open(root.path()).unwrap();
        reader.file(FileKey { agent: "codex", path: &source.to_string_lossy() }).unwrap()
    };
    let before = state().unwrap();
    std::fs::create_dir_all(destination.parent().unwrap()).unwrap();
    std::fs::rename(&source, &destination).unwrap();
    let fresh = destination
        .parent()
        .unwrap()
        .join("rollout-2026-12-09T12-00-00-00000000-0000-4000-8000-000000000002.jsonl");
    write_session(&fresh, "fresh", &host.home);
    for _ in 0..2 {
        collect(root.path(), &host, || true).unwrap();
        assert_eq!(state(), Some(before.clone()));
        let reader = catch_store::Reader::open(root.path()).unwrap();
        assert!(
            reader.file(FileKey { agent: "codex", path: &destination.to_string_lossy() }).unwrap().is_none()
        );
        assert_eq!(reader.session_files("codex", "moved").unwrap().len(), 1);
        assert_eq!(reader.session("codex", "moved").unwrap().unwrap().turn_count, 1);
        assert_eq!(reader.session("codex", "fresh").unwrap().unwrap().turn_count, 1);
    }
    foreground(root.path(), &host);
    assert!(state().is_none());
    let reader = catch_store::Reader::open(root.path()).unwrap();
    let after =
        reader.file(FileKey { agent: "codex", path: &destination.to_string_lossy() }).unwrap().unwrap();
    assert_eq!(after.id, before.id);
    assert_eq!(after.cursor, before.cursor);
    assert_eq!(after.record_count, before.record_count);
    assert!(after.archived);
    assert_eq!(reader.session_files("codex", "moved").unwrap().len(), 1);
    let session = reader.session("codex", "moved").unwrap().unwrap();
    assert_eq!(session.turn_count, 1);
    assert!(session.archived);
}
