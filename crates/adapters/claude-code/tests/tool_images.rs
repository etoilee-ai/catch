use catch_domain::{ChatImageSender, ChatKind, HostEnv};
use serde_json::{Value, json};

const PNG: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQilwCAAHAASCTVdflAAAAAElFTkSuQmCC";

fn result(content: &Value) -> String {
    json!({"type":"user", "sessionId":"s", "message":{"content":[{
        "type":"tool_result", "tool_use_id":"read", "content":content
    }]}})
    .to_string()
}

fn image(data: &str) -> Value {
    json!({"type":"image", "source":{"type":"base64", "media_type":"image/png", "data":data}})
}

#[test]
fn tool_images_use_image_details_and_keep_text_out_of_the_user_prompts() {
    let adapter = catch_adapter_claude_code::adapter(&HostEnv::default());
    let raw = result(&json!([{"type":"text", "text":"Screenshot loaded"}, image(PNG), image(PNG)]));
    let rows = adapter.parser.history(&raw, "result");
    assert_eq!(rows.len(), 3, "tool images must use the image renderer (docs/agent-format-drift.md)");
    assert_eq!(rows[0].entry.kind, ChatKind::Tool);
    assert_eq!(rows[0].entry.status, "completed");
    assert_eq!(rows[0].entry.text, "Screenshot loaded");
    assert!(!rows[0].detail.as_ref().unwrap().contains(PNG));
    assert_ne!(rows[1].entry.id, rows[2].entry.id);
    for row in &rows[1..] {
        assert_eq!(row.entry.kind, ChatKind::Image);
        let metadata = row.entry.image.as_ref().unwrap();
        assert_eq!(metadata.sender, ChatImageSender::Assistant);
        assert_eq!(metadata.tool_id.as_deref(), Some("tool/read"));
        assert!(metadata.message_id.is_none());
        assert!(row.entry.text.is_empty());
        let detail: Value = serde_json::from_str(row.detail.as_ref().unwrap()).unwrap();
        assert_eq!(detail["mimeType"], "image/png");
        assert_eq!(detail["data"], PNG);
    }
    assert!(adapter.parser.parse(&raw).events.is_empty());
    let archived = catch_adapter_claude_code::archive_record(&raw);
    assert!(!archived.contains(PNG));
    let archived = adapter.parser.history_with_neighbors(
        &archived,
        "result",
        catch_source::HistoryNeighbors { archived: true, previous: None, next: None },
    );
    assert_eq!(archived.len(), 3, "reduced explicit image blocks retain their presence");
    assert!(archived[0].detail.is_none());
    assert!(archived[0].entry.unavailable_bytes > 0);
    assert!(
        archived[1..].iter().all(|row| row.entry.kind == ChatKind::Image
            && row.entry.detail_bytes == 0
            && row.detail.is_none())
    );
}

#[test]
fn an_image_only_tool_result_has_no_encoded_text_output() {
    let adapter = catch_adapter_claude_code::adapter(&HostEnv::default());
    let rows = adapter.parser.history(&result(&json!([image(PNG)])), "result");
    assert_eq!(rows.len(), 2);
    assert!(rows[0].entry.text.is_empty());
    assert_eq!(rows[0].entry.detail_bytes, 0);
    assert!(rows[0].detail.is_none());
    assert_eq!(rows[1].entry.kind, ChatKind::Image);
}

#[test]
fn malformed_images_show_a_reason_without_dumping_the_payload() {
    let adapter = catch_adapter_claude_code::adapter(&HostEnv::default());
    let rows = adapter.parser.history(&result(&json!([image("not-a-png")])), "result");
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|row| row.entry.text.is_empty() && row.detail.is_none()));
    assert_eq!(rows[1].entry.status, "malformed_image");
}

#[test]
fn image_shaped_stdout_stays_literal_text_and_unknown_blocks_are_preserved() {
    let adapter = catch_adapter_claude_code::adapter(&HostEnv::default());
    let stdout = json!([image(PNG)]).to_string();
    let rows = adapter.parser.history(&result(&json!(stdout)), "result");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].detail.as_deref(), Some(stdout.as_str()));
    let unknown = json!({"type":"future", "value":"keep this"});
    let rows = adapter.parser.history(&result(&json!([image(PNG), unknown])), "result");
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].detail.as_deref(), Some(json!([unknown]).to_string().as_str()));
}

#[test]
fn unknown_or_malformed_type_markers_never_turn_tool_output_into_images() {
    let adapter = catch_adapter_claude_code::adapter(&HostEnv::default());
    for kind in [
        catch_source::stripped(&json!("future")),
        json!({"$stripped":{"len":6,"xxh3":format!("{:016x}", catch_source::marker_hash_of("image"))}}),
        json!({"$stripped":{"len":5,"xxh3":"bad"}}),
    ] {
        let mut block = image(PNG);
        block["type"] = kind;
        let record = result(&json!([block]));
        for archived in [false, true] {
            let rows = adapter.parser.history_with_neighbors(
                &record,
                "result",
                catch_source::HistoryNeighbors { archived, previous: None, next: None },
            );
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0].entry.kind, ChatKind::Tool);
        }
    }
}

#[test]
fn a_marker_shaped_type_in_raw_tool_output_is_not_archive_provenance() {
    let adapter = catch_adapter_claude_code::adapter(&HostEnv::default());
    let mut block = image(PNG);
    block["type"] = catch_source::stripped(&json!("image"));
    let content = json!([{"type":"text", "text":"Visible output"}, block]);
    let raw = result(&content);
    assert_eq!(adapter.parser.history(&raw, "result").len(), 1);
    let rows = adapter.parser.history_with_neighbors(
        &raw,
        "result",
        catch_source::HistoryNeighbors { archived: false, previous: None, next: None },
    );
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].entry.kind, ChatKind::Tool);
    assert_eq!(rows[0].entry.unavailable_bytes, 0);
    assert!(rows[0].entry.text.contains("Visible output"));
    assert_eq!(serde_json::from_str::<Value>(rows[0].detail.as_ref().unwrap()).unwrap(), content);
}
