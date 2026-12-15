use catch_domain::{ChatImageSender, ChatKind, HostEnv};
use serde_json::{Value, json};

const PNG: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQilwCAAHAASCTVdflAAAAAElFTkSuQmCC";

fn result(kind: &str, output: &Value) -> String {
    json!({"type":"response_item", "payload":{"type":kind, "call_id":"view", "output":output}}).to_string()
}

#[test]
fn explicit_tool_images_are_previewed_without_serializing_them_as_text() {
    let adapter = catch_adapter_codex::adapter(&HostEnv::default());
    let image = json!({"type":"input_image", "image_url":format!("data:image/png;base64,{PNG}")});
    for kind in ["function_call_output", "custom_tool_call_output"] {
        let raw = result(kind, &json!([{"type":"input_text", "text":"Screenshot loaded"}, image, image]));
        let rows = adapter.parser.history(&raw, "record");
        assert_eq!(rows.len(), 3, "tool images need the image renderer (docs/agent-format-drift.md)");
        assert_eq!(rows[0].entry.kind, ChatKind::Tool);
        assert_eq!(rows[0].entry.text, "Screenshot loaded");
        assert!(!rows[0].detail.as_ref().unwrap().contains(PNG));
        assert_ne!(rows[1].entry.id, rows[2].entry.id);
        for row in &rows[1..] {
            assert_eq!(row.entry.kind, ChatKind::Image);
            assert_eq!(row.entry.image.as_ref().unwrap().sender, ChatImageSender::Assistant);
            assert_eq!(row.entry.image.as_ref().unwrap().tool_id.as_deref(), Some("tool/view"));
            assert!(row.entry.text.is_empty());
            assert_eq!(serde_json::from_str::<Value>(row.detail.as_ref().unwrap()).unwrap()["data"], PNG);
        }
        assert!(adapter.parser.parse(&raw).events.is_empty());
        let archived = catch_adapter_codex::archive_record(&raw);
        assert!(!archived.contains(PNG));
        let archived = adapter.parser.history(&archived, "record");
        assert!(archived[0].detail.is_none());
        assert!(archived[0].entry.unavailable_bytes > 0);

        let rows = adapter.parser.history(&result(kind, &json!([image])), "record");
        assert_eq!(rows.len(), 2);
        assert!(rows[0].entry.text.is_empty() && rows[0].detail.is_none());
    }
}

#[test]
fn image_shaped_stdout_stays_literal_and_unknown_tool_blocks_remain_available() {
    let adapter = catch_adapter_codex::adapter(&HostEnv::default());
    let image = json!({"type":"input_image", "image_url":format!("data:image/png;base64,{PNG}")});
    let stdout = json!([image]).to_string();
    let rows = adapter.parser.history(&result("function_call_output", &json!(stdout)), "record");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].detail.as_deref(), Some(stdout.as_str()));
    let unknown = json!({"type":"future", "body":"keep this"});
    let rows = adapter.parser.history(&result("function_call_output", &json!([image, unknown])), "record");
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].detail.as_deref(), Some(json!([unknown]).to_string().as_str()));
}

#[test]
fn remote_and_malformed_tool_images_are_not_used_as_fetchable_urls_or_text() {
    let adapter = catch_adapter_codex::adapter(&HostEnv::default());
    for url in ["https://example.invalid/a.png", "data:image/png;base64,AA=="] {
        let raw = result("function_call_output", &json!([{"type":"input_image", "image_url":url}]));
        let rows = adapter.parser.history(&raw, "record");
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().all(|row| row.entry.text.is_empty() && row.detail.is_none()));
        assert_eq!(rows[1].entry.kind, ChatKind::Image);
        assert!(!rows[1].entry.status.is_empty());
    }
}
