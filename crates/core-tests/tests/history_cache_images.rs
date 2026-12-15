use catch_domain::{ChatKind, HostEnv};
use catch_engine::{Engine, history};
use catch_store::Writer;
use serde_json::json;
use std::io::Write;

#[test]
fn appended_canonical_image_message_revises_the_cached_response_item_tail() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let path = home.join(".codex/sessions/2026/11/27/rollout-s.jsonl");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let host = HostEnv { home, ..Default::default() };
    let image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQilwCAAHAASCTVdflAAAAAElFTkSuQmCC";
    let header = json!({"type":"session_meta", "payload":{"id":"s", "cwd":dir.path()}});
    let response = json!({"type":"response_item", "payload":{"type":"message", "role":"user", "content":[
        {"type":"input_text", "text":"inspect"}, {"type":"input_image", "image_url":image}
    ]}});
    std::fs::write(&path, format!("{header}\n{response}\n")).unwrap();
    let adapters = catch_registry::adapters(&host);
    let mut engine =
        Engine::new(Writer::open(&dir.path().join("data")).unwrap(), catch_registry::adapters(&host), host);
    assert!(engine.sync().unwrap().failures.is_empty());
    let cache = history::HistoryCache::default();
    let before = cache.read_scoped(&adapters, engine.reader(), "codex", "s", None).unwrap();
    assert!(before.entries.iter().all(|entry| entry.kind != ChatKind::Image));
    let event =
        json!({"type":"event_msg", "payload":{"type":"user_message", "message":"inspect", "images":[image]}});
    writeln!(std::fs::OpenOptions::new().append(true).open(&path).unwrap(), "{event}").unwrap();
    let after = cache.read_scoped(&adapters, engine.reader(), "codex", "s", None).unwrap();
    let full = history::read(&adapters, engine.reader(), "codex", "s").unwrap();
    assert_eq!(serde_json::to_value(&after).unwrap(), serde_json::to_value(full).unwrap());
    let images: Vec<_> = after.entries.iter().filter(|entry| entry.kind == ChatKind::Image).collect();
    assert_eq!(images.len(), 1);
    let owner = images[0].image.as_ref().unwrap().message_id.as_ref().unwrap();
    assert!(
        after
            .entries
            .iter()
            .any(|entry| entry.message_id.as_ref().unwrap_or(&entry.id) == owner
                && entry.kind == ChatKind::User)
    );
    let detail = history::detail(&adapters, engine.reader(), "codex", "s", &images[0].id).unwrap();
    assert!(detail.raw.contains(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQilwCAAHAASCTVdflAAAAAElFTkSuQmCC"
    ));
    drop(engine);
    dir.close().unwrap();
}
