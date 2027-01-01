use catch_domain::Event;
use serde_json::json;

#[test]
fn recorded_call_start_is_silent_and_its_input_stays_reduced() {
    let raw =
        include_str!("../../../../fixtures/claude-code/2.1.358/projects/example-demo/call-started.jsonl")
            .trim();
    let archived = catch_adapter_claude_code::archive_record(raw);
    let original: serde_json::Value = serde_json::from_str(raw).unwrap();
    let reduced: serde_json::Value = serde_json::from_str(&archived).unwrap();
    catch_source::archive_contract::assert_archive_structure(&original, &reduced);
    for value in ["Write", "catch format test", "/Users/user/work/demo/note.txt", "call_catch_2"] {
        assert!(!archived.contains(value), "call-started must not retain tool input: {value}");
    }
    let adapter = catch_adapter_claude_code::adapter(&catch_domain::HostEnv {
        home: "/nonexistent".into(),
        vars: Default::default(),
    });
    for record in [raw, &archived] {
        assert!(adapter.parser.parse(record).events.is_empty(), "{record}");
        assert!(adapter.parser.history(record, "call-start").is_empty());
    }
    assert_eq!(adapter.parser.parse(raw), adapter.parser.parse(&archived));
}

#[test]
fn recorded_request_route_is_silent_in_raw_and_archived_history() {
    let raw =
        include_str!("../../../../fixtures/claude-code/2.1.337/projects/example-demo/request-route.jsonl")
            .trim();
    let archived = catch_adapter_claude_code::archive_record(raw);
    assert!(!archived.contains("customEndpoint"));
    assert!(!archived.contains("token"));
    let adapter = catch_adapter_claude_code::adapter(&catch_domain::HostEnv {
        home: "/nonexistent".into(),
        vars: Default::default(),
    });
    for record in [raw, &archived] {
        assert!(adapter.parser.parse(record).events.is_empty());
        assert!(adapter.parser.history(record, "route").is_empty());
    }
}

#[test]
fn unknown_attachments_are_metadata_unless_a_person_wrote_them() {
    let metadata = |record_type: &str| Event::Unknown { record_type: record_type.into(), metadata: true };
    let conversation =
        |record_type: &str| Event::Unknown { record_type: record_type.into(), metadata: false };
    let cases = [
        // `budget_usd` had this shape before it was reviewed.
        (
            json!({"type":"attachment", "uuid":"u2", "parentUuid":"u1", "renderedRole":"system", "attachment":{
                "type":"future_reminder", "nested":{"text":"private note"}
            }}),
            metadata("attachment:future_reminder"),
        ),
        // Injected context such as `nested_memory` is rendered as `user`; that is not a person.
        (
            json!({"type":"attachment", "renderedRole":"user", "attachment":{
                "type":"future_context", "content":"private note", "origin":{"kind":"task"}
            }}),
            metadata("attachment:future_context"),
        ),
        // Queued input carries the explicit human origin Catch reads prompts from.
        (
            json!({"type":"attachment", "renderedRole":"system", "attachment":{
                "type":"future_input", "origin":{"kind":"human"}, "prompt":"private note"
            }}),
            conversation("attachment:future_input"),
        ),
        // Without a type the attachment shows nothing of what it is.
        (
            json!({"type":"attachment", "attachment":{"text":"private note"}}),
            conversation("attachment:<missing>"),
        ),
    ];
    for (raw, expected) in cases {
        let raw = raw.to_string();
        let archived = catch_adapter_claude_code::archive_record(&raw);
        assert!(!archived.contains("private note"));
        // Replay reads the archive, so the original and the archived record decide the same.
        for record in [&raw, &archived] {
            assert_eq!(
                catch_adapter_claude_code::parse_record(record).events,
                std::slice::from_ref(&expected),
                "{record}"
            );
        }
    }
}

#[test]
fn unknown_blocks_and_changed_queued_prompt_shapes_are_visible_without_losing_known_text() {
    for (prompt, kind) in [
        (json!({"new":"shape"}), "attachment:queued_command.prompt:<invalid-shape>"),
        (json!([{"type":"future_block"}]), "attachment:queued_command.prompt:future_block"),
        (json!([{"type":"text", "text":7}]), "attachment:queued_command.prompt:text:<invalid-shape>"),
    ] {
        let raw = json!({"type":"attachment", "attachment":{
            "type":"queued_command", "origin":{"kind":"human"}, "prompt":prompt
        }})
        .to_string();
        for record in [&raw, &catch_adapter_claude_code::archive_record(&raw)] {
            assert_eq!(
                catch_adapter_claude_code::parse_record(record).events,
                [Event::Unknown { record_type: kind.into(), metadata: false }]
            );
        }
    }
    let record = json!({"type":"user", "message":{"content":[
        {"type":"text", "text":"kept words"}, {"type":"future_block"}, {"type":"another_future_block"}
    ]}})
    .to_string();
    let events = catch_adapter_claude_code::parse_record(&record).events;
    assert!(events.contains(&Event::Prompt { text: "kept words".into() }));
    assert!(
        events.contains(&Event::Unknown { record_type: "user.content:future_block".into(), metadata: false })
    );
    assert_eq!(
        events.iter().filter(|event| matches!(event, Event::Unknown { .. })).count(),
        1,
        "health counts records, not every unknown block inside them"
    );
}

#[test]
fn permission_mode_and_budget_reminders_are_silent_metadata() {
    // Claude Code 2.1.325 writes the session's permission mode on start and resume, and reminds the
    // model of a `--max-budget-usd` budget; neither is a turn, so neither warns in source health.
    for raw in [
        json!({"type":"permission-mode", "permissionMode":"auto", "sessionId":"s1"}),
        json!({"type":"attachment", "renderedRole":"system", "sessionId":"s1", "attachment":{
            "type":"budget_usd", "used":0, "total":0.15, "remaining":0.15
        }}),
    ] {
        let raw = raw.to_string();
        for record in [&raw, &catch_adapter_claude_code::archive_record(&raw)] {
            assert!(catch_adapter_claude_code::parse_record(record).events.is_empty(), "{record}");
        }
    }
}

#[test]
fn unreviewed_types_off_the_message_chain_are_counted_separately_in_diagnostics() {
    let metadata = |record_type: &str| Event::Unknown { record_type: record_type.into(), metadata: true };
    let conversation =
        |record_type: &str| Event::Unknown { record_type: record_type.into(), metadata: false };
    // `permission-mode` and `pr-link` had this shape before they were reviewed.
    let off_chain = json!({"type":"future-metadata", "sessionId":"s1", "detail":{"note":"private note"}});
    let cases = [
        (off_chain, metadata("future-metadata")),
        (
            json!({"type":"future-turn", "uuid":"u1", "parentUuid":null, "sessionId":"s1"}),
            conversation("future-turn"),
        ),
        (json!({"type":"future-turn", "parentUuid":"u0", "sessionId":"s1"}), conversation("future-turn")),
        (
            json!({"type":"future-turn", "sessionId":"s1", "message":{"content":"words"}}),
            conversation("future-turn"),
        ),
        // A record without a type shows nothing of what it is.
        (json!({"sessionId":"s1"}), conversation("")),
    ];
    for (raw, expected) in cases {
        let raw = raw.to_string();
        let archived = catch_adapter_claude_code::archive_record(&raw);
        assert!(!archived.contains("private note"));
        // Replay reads the archive, so the original and the archived record decide the same.
        for record in [&raw, &archived] {
            assert_eq!(
                catch_adapter_claude_code::parse_record(record).events,
                std::slice::from_ref(&expected),
                "{record}"
            );
        }
    }
    let unreadable = "{not json";
    for record in [unreadable, &catch_adapter_claude_code::archive_record(unreadable)] {
        assert_eq!(catch_adapter_claude_code::parse_record(record).events, [conversation("$unreadable")]);
    }
}
