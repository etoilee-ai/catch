use catch_domain::{ChatImageSender, ChatKind, Event, HostEnv};
use serde_json::{Value, json};

const PNG: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQilwCAAHAASCTVdflAAAAAElFTkSuQmCC";

fn queued(prompt: &Value) -> Value {
    json!({"type":"attachment", "sessionId":"session", "uuid":"queued", "attachment":{
        "type":"queued_command", "origin":{"kind":"human"}, "prompt":prompt
    }})
}

fn adapter() -> catch_source::SourceAdapter {
    catch_adapter_claude_code::adapter(&HostEnv::default())
}

#[test]
fn queued_blocks_keep_human_text_and_images_without_archiving_image_bytes() {
    let raw = queued(&json!([
        {"type":"text", "text":"  first line  "},
        {"type":"image", "source":{"type":"base64", "media_type":"image/png", "data":PNG}},
        {"type":"text", "text":"second line\n"}
    ]));
    let original = raw.to_string();
    let archived = catch_adapter_claude_code::archive_record(&original);
    assert!(!archived.contains(PNG));
    let parser = adapter().parser;
    for record in [&original, &archived] {
        assert_eq!(
            parser.parse(record).events,
            [Event::Prompt { text: "  first line  \nsecond line\n".into() }]
        );
        let rows = parser.history(record, "queued");
        assert_eq!(rows.iter().filter(|row| row.entry.kind == ChatKind::User).count(), 1);
        let image = rows.iter().find_map(|row| row.entry.image.as_ref()).expect("the queued image");
        assert_eq!(image.sender, ChatImageSender::User);
    }
    assert!(
        parser
            .history(&original, "queued")
            .iter()
            .any(|row| row.detail.as_deref().is_some_and(|detail| detail.contains(PNG)))
    );
    assert!(parser.history(&archived, "queued").iter().all(|row| row.detail.is_none()));
}

#[test]
fn a_queued_image_without_words_is_a_human_image_turn() {
    let raw = queued(&json!([{"type":"image", "source":{"data":PNG}}])).to_string();
    for record in [&raw, &catch_adapter_claude_code::archive_record(&raw)] {
        assert_eq!(adapter().parser.parse(record).events, [Event::ImagePrompt]);
    }
}

#[test]
fn queued_peer_tasks_and_unattributed_notifications_never_become_human_prompts() {
    let mut raw = queued(&json!([{"type":"text", "text":"not a human instruction"}]));
    for origin in [json!({"kind":"peer"}), json!({"kind":"task-notification"}), Value::Null] {
        raw["attachment"]["origin"] = origin;
        let archived = catch_adapter_claude_code::archive_record(&raw.to_string());
        assert!(!archived.contains("not a human instruction"));
        assert!(adapter().parser.parse(&archived).events.is_empty());
    }
}
