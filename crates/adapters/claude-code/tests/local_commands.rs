use catch_adapter_claude_code::{archive_record, parse_record};
use catch_domain::{ChatKind, Event, HostEnv};
use serde_json::json;

fn command(name: &str, args: &str) -> String {
    format!(
        "<command-name>{name}</command-name>\n<command-message>{}</command-message>\n<command-args>{args}</command-args>",
        name.trim_start_matches('/')
    )
}

#[test]
fn local_control_invocations_are_history_not_model_prompts() {
    let adapter = catch_adapter_claude_code::adapter(&HostEnv::default());
    for name in [
        "/usage",
        "/autocompact",
        "/compact",
        "/cost",
        "/stats",
        "/status",
        "/context",
        "/help",
        "/clear",
        "/reset",
        "/new",
        "/config",
        "/settings",
        "/model",
        "/permissions",
        "/theme",
        "/tasks",
    ] {
        let text = command(name, "");
        for content in [json!(text), json!([{"type":"text","text":text}])] {
            let raw = json!({"type":"user","uuid":"local","message":{"content":content}}).to_string();
            let archived = archive_record(&raw);
            assert!(archived.contains(name));
            for record in [&raw, &archived] {
                assert!(parse_record(record).events.is_empty(), "{name}");
                let rows = adapter.parser.history(record, "command");
                assert_eq!(rows.len(), 1);
                assert_eq!(rows[0].entry.kind, ChatKind::Notice);
                assert_eq!(rows[0].entry.text, name);
            }
        }
    }
}

#[test]
fn model_commands_and_literal_slashes_remain_prompts() {
    for text in [
        command("/review", "123"),
        command("/custom-check", "check changes"),
        command("/compact", "keep the requirements"),
        "/usage".into(),
        "/compact".into(),
        "/autocompact auto all".into(),
        "Explain /usage before running it".into(),
    ] {
        let expected = if text.starts_with("<command-name>/review") {
            "/review 123"
        } else if text.starts_with("<command-name>/custom-check") {
            "/custom-check check changes"
        } else if text.starts_with("<command-name>/compact") {
            "/compact keep the requirements"
        } else {
            &text
        };
        let raw = json!({"type":"user","message":{"content":text}}).to_string();
        for record in [&raw, &archive_record(&raw)] {
            assert_eq!(parse_record(record).events, [Event::Prompt { text: expected.into() }]);
        }
    }
}

#[test]
fn local_arguments_and_queued_history_share_the_same_classification() {
    let adapter = catch_adapter_claude_code::adapter(&HostEnv::default());
    let text = "<command-message>context</command-message>\n<command-name>/context</command-name>\n<command-args>all</command-args>";
    for record in [
        json!({"type":"user","message":{"content":text}}),
        json!({"type":"attachment","attachment":{"type":"queued_command","origin":{"kind":"human"},"prompt":text}}),
    ] {
        let raw = record.to_string();
        for line in [&raw, &archive_record(&raw)] {
            assert!(parse_record(line).events.is_empty());
            let rows = adapter.parser.history(line, "command");
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0].entry.kind, ChatKind::Notice);
            assert_eq!(rows[0].entry.text, "/context all");
        }
    }
    let mut injected = json!({"type":"user","isMeta":true,"message":{"content":text}});
    assert!(adapter.parser.history(&injected.to_string(), "injected").is_empty());
    injected["isMeta"] = json!(false);
    injected["origin"] = json!({"kind":"peer"});
    assert!(adapter.parser.history(&injected.to_string(), "injected").is_empty());
}

#[test]
fn compaction_controls_use_trimmed_arguments_without_hiding_user_instructions() {
    let adapter = catch_adapter_claude_code::adapter(&HostEnv::default());
    for (name, args) in [("/compact", " \n\t"), ("/autocompact", "auto all"), ("/autocompact", "500k")] {
        let text = command(name, args);
        for record in [
            json!({"type":"user","message":{"content":text}}),
            json!({"type":"user","message":{"content":[{"type":"text","text":text}]}}),
            json!({"type":"attachment","attachment":{"type":"queued_command","origin":{"kind":"human"},"prompt":text}}),
        ] {
            let raw = record.to_string();
            for line in [&raw, &archive_record(&raw)] {
                assert!(parse_record(line).events.is_empty(), "{name}: {args:?}");
                let rows = adapter.parser.history(line, "command");
                assert_eq!(rows.len(), 1);
                assert_eq!(rows[0].entry.kind, ChatKind::Notice);
                assert_eq!(rows[0].entry.text, format!("{name} {}", args.trim()).trim());
            }
        }
    }
    let text = command("/compact", "  keep the requirements \n");
    let raw = json!({"type":"attachment","attachment":{"type":"queued_command","origin":{"kind":"human"},"prompt":text}}).to_string();
    for line in [&raw, &archive_record(&raw)] {
        assert_eq!(
            parse_record(line).events,
            [Event::Prompt { text: "/compact keep the requirements".into() }]
        );
        let rows = adapter.parser.history(line, "command");
        assert_eq!(rows[0].entry.kind, ChatKind::User);
        assert_eq!(rows[0].entry.text, "/compact keep the requirements");
    }
}
