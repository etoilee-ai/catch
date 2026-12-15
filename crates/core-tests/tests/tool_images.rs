use catch_domain::{ChatImageSender, ChatKind, HostEnv};
use catch_engine::{Engine, history};
use catch_store::Writer;
use serde_json::{Value, json};

#[test]
fn tool_image_details_round_trip_through_source_history_without_archiving_image_bytes() {
    let home = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let host = HostEnv { home: home.path().into(), vars: Default::default() };
    let path = home.path().join(".claude/projects/demo/session.jsonl");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQilwCAAHAASCTVdflAAAAAElFTkSuQmCC";
    let lines = [
        json!({"type":"user", "sessionId":"s", "message":{"content":"Inspect the screenshot"}}),
        json!({"type":"assistant", "sessionId":"s", "message":{"content":[{
            "type":"tool_use", "id":"read", "name":"Read", "input":{"file_path":"/work/screen.png"}
        }, {
            "type":"tool_use", "id":"other", "name":"Read", "input":{"file_path":"/work/other.png"}
        }]}}),
        json!({"type":"user", "sessionId":"s", "message":{"content":[{
            "type":"tool_result", "tool_use_id":"other", "content":[
                {"type":"image", "source":{"type":"base64", "media_type":"image/png", "data":png}}
            ]
        }]}}),
        json!({"type":"user", "sessionId":"s", "message":{"content":[{
            "type":"tool_result", "tool_use_id":"read", "content":[
                {"type":"text", "text":"Screenshot loaded"},
                {"type":"image", "source":{"type":"base64", "media_type":"image/png", "data":png}}
            ]
        }]}}),
    ];
    let raw = lines.iter().map(Value::to_string).collect::<Vec<_>>().join("\n") + "\n";
    std::fs::write(&path, raw).unwrap();
    let adapters = catch_registry::adapters(&host);
    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), catch_registry::adapters(&host), host);
    assert!(engine.sync().unwrap().failures.is_empty());
    let source = history::read(&adapters, engine.reader(), "claude-code", "s").unwrap();
    assert!(source.source_available);
    let tool = source.entries.iter().find(|entry| entry.kind == ChatKind::Tool).unwrap();
    assert_eq!(tool.status, "completed");
    assert_eq!(tool.title, "Read");
    assert_eq!(tool.paths, ["/work/screen.png"]);
    assert_eq!(tool.text, "Screenshot loaded");
    let text = history::detail(&adapters, engine.reader(), "claude-code", "s", &tool.id).unwrap().raw;
    assert!(!text.contains(png));
    let image = source.entries.iter().find(|entry| entry.kind == ChatKind::Image).expect(
        "tool image results must reach the conversation's image renderer (docs/agent-format-drift.md)",
    );
    let other = source.entries.iter().find(|entry| entry.paths == ["/work/other.png"]).unwrap();
    let images: Vec<_> = source.entries.iter().filter(|entry| entry.kind == ChatKind::Image).collect();
    assert_eq!(images.len(), 2);
    for (image, owner) in images.into_iter().zip([other, tool]) {
        assert_eq!(
            serde_json::to_value(&image.image).unwrap()["tool_id"],
            owner.id,
            "out-of-order results must retain their producing call (docs/agent-format-drift.md)"
        );
    }
    assert!(image.id.starts_with("source/"));
    assert_eq!(image.image.as_ref().unwrap().sender, ChatImageSender::Assistant);
    let detail = history::detail(&adapters, engine.reader(), "claude-code", "s", &image.id).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&detail.raw).unwrap()["data"], png);
    let catch_domain::ChatDetailView::Image {
        mime_type,
        data: catch_domain::ChatDetailText::Slice { start_utf16, end_utf16 },
    } = detail.view
    else {
        panic!("source images need a typed view")
    };
    assert_eq!(mime_type, "image/png");
    assert_eq!(
        String::from_utf16(
            &detail
                .raw
                .encode_utf16()
                .skip(start_utf16 as usize)
                .take((end_utf16 - start_utf16) as usize)
                .collect::<Vec<_>>()
        )
        .unwrap(),
        png
    );
    assert_eq!(detail.copy, catch_domain::ChatDetailText::Raw);
    std::fs::remove_file(&path).unwrap();
    assert!(history::detail(&adapters, engine.reader(), "claude-code", "s", &image.id).is_err());
    let archive = history::read(&adapters, engine.reader(), "claude-code", "s").unwrap();
    assert!(!archive.source_available);
    let images: Vec<_> = archive.entries.iter().filter(|entry| entry.kind == ChatKind::Image).collect();
    assert_eq!(images.len(), 2);
    assert!(images.iter().all(|entry| entry.detail_bytes == 0 && entry.unavailable_bytes > 0));
    let tool = archive.entries.iter().find(|entry| entry.kind == ChatKind::Tool).unwrap();
    assert!(tool.unavailable_bytes > 0);
    assert_eq!(tool.detail_bytes, 0);
    assert!(!serde_json::to_string(&archive).unwrap().contains(png));
    drop(engine);
    data.close().unwrap();
    home.close().unwrap();
}
