use catch_adapter_claude_code::{archive_record, parse_record};
use catch_domain::Event;
use serde_json::{Value, json};

#[test]
fn automatic_turns_never_become_prompts_even_without_origin_or_meta_flags() {
    for origin in ["host_synthetic", "auto_continuation", "task_notification", "peer"] {
        for content in
            [json!("Automatic notification"), json!([{"type":"text","text":"Automatic notification"}])]
        {
            let record = json!({"type":"user","turnOrigin":origin,"promptSource":"sdk",
                "message":{"role":"user","content":content}})
            .to_string();
            assert!(parse_record(&record).events.is_empty(), "{origin}");
            let archived = archive_record(&record);
            assert!(!archived.contains("Automatic notification"), "{origin}");
            assert!(parse_record(&archived).events.is_empty(), "{origin}");
        }
    }
    let record = json!({"type":"user","promptSource":"system",
        "message":{"content":"Automatic notification"}})
    .to_string();
    assert!(parse_record(&record).events.is_empty());
    assert!(!archive_record(&record).contains("Automatic notification"));
}

#[test]
fn human_and_legacy_sdk_input_keep_notification_tags_verbatim() {
    for origin in [None, Some("human"), Some("sdk")] {
        for text in [
            "<system-reminder>Example session finished a turn.</system-reminder>",
            "<ci-monitor-event>Example PR status changed.</ci-monitor-event>",
        ] {
            for content in [json!(text), json!([{"type":"text","text":text}])] {
                let mut record = json!({"type":"user","promptSource":"sdk","message":{"content":content}});
                if let Some(origin) = origin {
                    record["turnOrigin"] = Value::String(origin.into());
                }
                let raw = record.to_string();
                let expected = vec![Event::Prompt { text: text.into() }];
                assert_eq!(parse_record(&raw).events, expected);
                assert_eq!(parse_record(&archive_record(&raw)).events, expected);
            }
        }
    }
}
