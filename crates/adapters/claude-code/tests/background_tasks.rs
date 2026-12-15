use catch_adapter_claude_code::{archive_record, parse_record};
use catch_domain::{Event, HostEnv};
use serde_json::Value;

const HELPERS: [&str; 5] = [
    include_str!("../../../../fixtures/claude-code/2.1.332/projects/observer-helpers/helper-1.jsonl"),
    include_str!("../../../../fixtures/claude-code/2.1.332/projects/observer-helpers/helper-2.jsonl"),
    include_str!("../../../../fixtures/claude-code/2.1.332/projects/observer-helpers/helper-3.jsonl"),
    include_str!("../../../../fixtures/claude-code/2.1.332/projects/observer-helpers/helper-4.jsonl"),
    include_str!("../../../../fixtures/claude-code/2.1.332/projects/observer-helpers/helper-5.jsonl"),
];

#[test]
fn recorded_plugin_helpers_are_not_user_prompts_or_user_history() {
    let adapter = catch_adapter_claude_code::adapter(&HostEnv::default());
    for raw in HELPERS {
        assert!(parse_record(raw).events.is_empty());
        let archived = archive_record(raw);
        assert!(!archived.contains("background_payload_"));
        for record in [raw, &archived] {
            assert!(parse_record(record).events.is_empty());
            assert!(adapter.parser.history(record, "helper").is_empty());
        }
    }
}

fn request() -> Value {
    serde_json::from_str(HELPERS[0]).expect("recorded helper fixture is valid JSON")
}

fn body(record: &Value) -> &str {
    record["message"]["content"][0]["text"].as_str().expect("recorded helper holds a text block")
}

#[test]
fn sdk_input_requires_both_observer_provenance_and_the_complete_template_to_be_automatic() {
    let original = request();
    let mut ordinary = Vec::new();
    for (key, value) in [
        ("cwd", "/work/project"),
        ("cwd", "/Users/user/.claude-mem/observer-sessions/project"),
        ("cwd", "/Users/user/.claude-mem/observer-sessions/-1/project"),
        ("entrypoint", "claude-desktop"),
        ("turnOrigin", "human"),
        ("promptSource", "typed"),
    ] {
        let mut record = original.clone();
        record[key] = Value::String(value.into());
        ordinary.push(record);
    }
    let mut human = original.clone();
    human["origin"] = serde_json::json!({"kind":"human"});
    ordinary.push(human);
    for text in [
        "Review the current change".to_owned(),
        format!("Explain this template:\n{}", body(&original)),
        body(&original).replace("</payload>", ""),
        body(&original).replace("8192 characters.", "0 characters."),
        body(&original).replace("Keep the original ordering.", "Summarize freely."),
    ] {
        let mut record = original.clone();
        record["message"]["content"][0]["text"] = Value::String(text);
        ordinary.push(record);
    }
    for record in ordinary {
        let expected = vec![Event::Prompt { text: body(&record).into() }];
        let raw = record.to_string();
        assert_eq!(parse_record(&raw).events, expected);
        assert_eq!(parse_record(&archive_record(&raw)).events, expected);
    }
}

#[test]
fn windows_paths_and_scalar_sdk_messages_use_the_same_rule() {
    let mut record = request();
    record["cwd"] = Value::String(r"C:\Users\user\.claude-mem\observer-sessions\42".into());
    record["message"]["content"] = Value::String(body(&request()).replace("8192", "4096"));
    assert!(parse_record(&record.to_string()).events.is_empty());
    assert!(!archive_record(&record.to_string()).contains("background_payload_"));
}
