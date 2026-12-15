use super::*;

fn update(live: &Live, value: serde_json::Value) {
    // Match runtime.rs: the extension payload crosses the typed SDK before reaching state.
    let mut envelope = json!({"sessionId":"session"});
    envelope["update"] = value;
    let notification: SessionNotification = serde_json::from_value(envelope).unwrap();
    let value = serde_json::to_value(notification.update).unwrap();
    live.edit(|state| state.update(&value)).unwrap();
}

#[test]
fn a_native_failed_text_block_is_readable_in_the_default_preview() {
    let (chats, live, _, _) = setup(Some("session"));
    live.edit(|state| state.view.phase = ChatPhase::Running);
    let stderr = "```\nExit code 9\nQA-CLAUDE-STDERR\n```";
    update(
        &live,
        json!({"sessionUpdate":"tool_call", "toolCallId":"bash-failed", "title":"Run command",
        "kind":"execute", "status":"in_progress", "rawInput":{"command":"sh -c 'exit 9'"}}),
    );
    // This content shape was observed in the native acceptance of the fixed Claude ACP adapter.
    let content = json!([{"type":"content", "content":{"type":"text", "text":stderr}}]);
    update(
        &live,
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"bash-failed",
        "status":"failed", "content":content}),
    );
    let entry = &live.snapshot().entries[0];
    assert_eq!(
        entry.text, stderr,
        "failed text preview must be decoded before truncation (docs/agent-format-drift.md)"
    );
    assert_eq!(entry.status, "failed");
    assert_eq!(entry.detail_format, None, "the full detail still contains structured ACP blocks");
    let full = chats.detail("runtime-1", &entry.id).unwrap();
    assert_eq!(serde_json::from_str::<serde_json::Value>(&full).unwrap(), content);
    assert_eq!(entry.detail_bytes as usize, full.len());
    update(&live, json!({"sessionUpdate":"tool_call_update", "toolCallId":"bash-failed", "status":"failed"}));
    assert_eq!(live.snapshot().entries[0].text, stderr);
    assert_eq!(chats.detail("runtime-1", &entry.id).unwrap(), full);
}

#[test]
fn large_text_blocks_are_joined_then_bounded_without_truncating_the_full_detail() {
    let (chats, live, _, _) = setup(Some("session"));
    live.edit(|state| state.view.phase = ChatPhase::Running);
    let first = "discarded prefix".to_owned() + &"界".repeat(3000) + "end of first block";
    let last = "Exit code 9\nQA-CLAUDE-STDERR";
    let content = json!([
        {"type":"content", "content":{"type":"text", "text":first}},
        {"type":"content", "content":{"type":"text", "text":last}},
    ]);
    update(
        &live,
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"long-failed",
        "status":"failed", "content":content}),
    );
    let snapshot = live.snapshot();
    let entry = &snapshot.entries[0];
    assert!(entry.text.ends_with("end of first block\n\nExit code 9\nQA-CLAUDE-STDERR"));
    assert_eq!(entry.text.chars().count(), 2000);
    assert!(!entry.text.contains("discarded prefix"));
    let full = chats.detail("runtime-1", &entry.id).unwrap();
    assert_eq!(serde_json::from_str::<serde_json::Value>(&full).unwrap(), content);
    assert!(entry.detail_bytes as usize > entry.text.len());
    update(&live, json!({"sessionUpdate":"tool_call_update", "toolCallId":"long-failed", "title":"Bash"}));
    assert_eq!(live.snapshot().entries[0].text, entry.text, "status-only metadata keeps the decoded tail");
}

#[test]
fn literal_json_and_non_text_blocks_do_not_become_text_protocol_by_their_contents() {
    let (chats, live, _, _) = setup(Some("session"));
    live.edit(|state| state.view.phase = ChatPhase::Running);
    let literal =
        r#"[{"type":"content","content":{"type":"text","text":"keep every field"},"extra":"literal"}]"#;
    update(
        &live,
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"literal",
        "status":"failed", "rawOutput":literal}),
    );
    assert_eq!(live.snapshot().entries[0].text, literal);
    assert_eq!(chats.detail("runtime-1", "tool-literal").unwrap(), literal);
    let blocks = json!([
        {"type":"diff", "path":"/qa/changed", "oldText":"old", "newText":"new"},
        {"type":"content", "content":{"type":"image", "mimeType":"image/png", "data":"opaque"}},
    ]);
    update(&live, json!({"sessionUpdate":"tool_call_update", "toolCallId":"structured", "content":blocks}));
    let snapshot = live.snapshot();
    let full = chats.detail("runtime-1", "tool-structured").unwrap();
    assert_eq!(snapshot.entries[1].text, full);
    assert_eq!(serde_json::from_str::<serde_json::Value>(&full).unwrap(), blocks);
    assert_eq!(snapshot.entries[1].has_file_diff, Some(true));
    update(
        &live,
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"literal-terminal", "status":"failed",
        "_meta":{"terminal_output_delta":{"terminal_id":"literal-terminal", "data":literal}}}),
    );
    let snapshot = live.snapshot();
    assert_eq!(snapshot.entries[2].text, literal);
    assert_eq!(snapshot.entries[2].detail_format, Some(catch_domain::ChatDetailFormat::Text));
    assert_eq!(chats.detail("runtime-1", "tool-literal-terminal").unwrap(), literal);
}

#[test]
fn live_raw_strings_keep_utf8_full_details_and_metadata_only_updates() {
    let (chats, live, _, _) = setup(Some("session"));
    live.edit(|state| state.view.phase = ChatPhase::Running);
    let raw = "first line\n\"quoted\" ".to_owned() + &"界".repeat(2500) + "\nlast \"line\"";
    update(
        &live,
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"raw-string", "status":"failed", "rawOutput":raw}),
    );
    let snapshot = live.snapshot();
    let entry = &snapshot.entries[0];
    assert_eq!(
        chats.detail("runtime-1", &entry.id).unwrap(),
        raw,
        "live string details must be verbatim (docs/agent-format-drift.md)"
    );
    assert_eq!(entry.detail_format, Some(catch_domain::ChatDetailFormat::Text));
    assert_eq!(entry.has_file_diff, Some(false));
    assert_eq!(entry.detail_bytes as usize, raw.len());
    assert_eq!(entry.text.chars().count(), 2000);
    assert!(entry.text.ends_with("\nlast \"line\""));
    assert!(!entry.text.contains("first line"));
    update(
        &live,
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"raw-string", "status":"completed", "title":"Run command"}),
    );
    let snapshot = live.snapshot();
    let unchanged = &snapshot.entries[0];
    assert_eq!(unchanged.text, entry.text);
    assert_eq!(unchanged.detail_bytes, entry.detail_bytes);
    assert_eq!(unchanged.detail_format, entry.detail_format);
    assert_eq!(unchanged.has_file_diff, entry.has_file_diff);
    assert_eq!(chats.detail("runtime-1", &entry.id).unwrap(), raw);
}

#[test]
fn live_raw_strings_and_real_structured_details_reset_their_format_at_each_new_value() {
    let (chats, live, _, _) = setup(Some("session"));
    live.edit(|state| state.view.phase = ChatPhase::Running);
    let literal = r#"[{"type":"content","content":{"type":"text","text":"visible"},"extra":"keep"}]"#;
    update(
        &live,
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"transition", "status":"failed", "rawOutput":literal}),
    );
    assert_eq!(chats.detail("runtime-1", "tool-transition").unwrap(), literal);
    assert_eq!(live.snapshot().entries[0].detail_format, Some(catch_domain::ChatDetailFormat::Text));
    let blocks = json!([{"type":"diff", "path":"/qa/changed", "oldText":"old", "newText":"new"}]);
    update(&live, json!({"sessionUpdate":"tool_call_update", "toolCallId":"transition", "content":blocks}));
    let structured = live.snapshot();
    assert_eq!(structured.entries[0].detail_format, None);
    assert_eq!(structured.entries[0].has_file_diff, Some(true));
    let full = chats.detail("runtime-1", "tool-transition").unwrap();
    assert_eq!(serde_json::from_str::<serde_json::Value>(&full).unwrap(), blocks);
    assert!(full.contains('\n'), "actual structured details keep their pretty representation");
    update(
        &live,
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"transition", "status":"completed"}),
    );
    assert_eq!(live.snapshot().entries[0].detail_format, None);
    assert_eq!(chats.detail("runtime-1", "tool-transition").unwrap(), full);
    update(
        &live,
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"transition", "rawOutput":literal}),
    );
    let text = live.snapshot();
    assert_eq!(text.entries[0].detail_format, Some(catch_domain::ChatDetailFormat::Text));
    assert_eq!(text.entries[0].has_file_diff, Some(false));
    assert_eq!(text.entries[0].text, literal);
    assert_eq!(text.entries[0].detail_bytes as usize, literal.len());
    assert_eq!(chats.detail("runtime-1", "tool-transition").unwrap(), literal);
    let object = json!({"content":{"text":"preserve object"},"extra":"keep too"});
    update(&live, json!({"sessionUpdate":"tool_call_update", "toolCallId":"transition", "rawOutput":object}));
    let structured = live.snapshot();
    assert_eq!(structured.entries[0].detail_format, None);
    assert_eq!(structured.entries[0].has_file_diff, None);
    let full = chats.detail("runtime-1", "tool-transition").unwrap();
    assert_eq!(serde_json::from_str::<serde_json::Value>(&full).unwrap(), object);
}

#[test]
fn live_raw_output_does_not_acquire_the_source_text_block_policy() {
    let (chats, live, _, _) = setup(Some("session"));
    live.edit(|state| state.view.phase = ChatPhase::Running);
    let blocks = json!([{"type":"input_text", "text":"keep source-shaped raw output"}]);
    update(
        &live,
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"raw-source",
        "status":"completed", "rawOutput":blocks}),
    );
    let snapshot = live.snapshot();
    let entry = &snapshot.entries[0];
    let full = chats.detail("runtime-1", &entry.id).unwrap();
    assert_eq!(entry.detail_format, None);
    assert_eq!(entry.text, full);
    assert_eq!(serde_json::from_str::<serde_json::Value>(&full).unwrap(), blocks);
    update(
        &live,
        json!({"sessionUpdate":"tool_call_update", "toolCallId":"raw-source", "status":"completed"}),
    );
    assert_eq!(live.snapshot().entries[0].detail_format, None);
    assert_eq!(chats.detail("runtime-1", &entry.id).unwrap(), full);
}

#[test]
fn equal_size_and_tail_replacements_have_distinct_authoritative_versions() {
    let (chats, live, _, _) = setup(Some("session"));
    let mut versions = Vec::new();
    for prefix in ["A", "B"] {
        let raw = prefix.to_owned() + &"界".repeat(2000);
        update(&live, json!({"sessionUpdate":"tool_call_update", "toolCallId":"same", "rawOutput":raw}));
        let entry = serde_json::to_value(&live.snapshot().entries[0]).unwrap();
        assert_eq!(entry["preview_truncated"], true);
        let version =
            entry["detail_revision"].as_str().expect("retained detail has a JS-safe version").to_owned();
        update(&live, json!({"sessionUpdate":"tool_call_update", "toolCallId":"same", "status":"completed"}));
        assert_eq!(serde_json::to_value(&live.snapshot().entries[0]).unwrap()["detail_revision"], version);
        assert_eq!(chats.detail("runtime-1", "tool-same").unwrap(), raw);
        versions.push(version);
    }
    assert_ne!(versions[0], versions[1]);
}

#[test]
fn live_readable_preview_cut_uses_scalar_count_not_payload_bytes() {
    let (chats, live, _, _) = setup(Some("session"));
    for count in [1999, 2000, 2001] {
        let raw = "🌿".repeat(count);
        for structured in [false, true] {
            let value = if structured {
                json!([{"type":"content", "content":{"type":"text", "text":raw}}])
            } else {
                json!(raw)
            };
            update(
                &live,
                json!({"sessionUpdate":"tool_call_update", "toolCallId":"bound", "rawOutput":value}),
            );
            let entry = live.snapshot().entries.remove(0);
            assert_eq!(entry.preview_truncated, Some(count > 2000));
            assert_eq!(entry.text, "🌿".repeat(count.min(2000)));
            let full = chats.detail("runtime-1", &entry.id).unwrap();
            if structured {
                assert_eq!(serde_json::from_str::<serde_json::Value>(&full).unwrap(), value);
            } else {
                assert_eq!(full, raw);
            }
        }
    }
}

#[test]
fn versioned_detail_rejects_delayed_ui_metadata_before_returning_another_body_or_format() {
    let (chats, live, _, _) = setup(Some("session"));
    update(&live, json!({"sessionUpdate":"tool_call_update", "toolCallId":"race", "rawOutput":"old body"}));
    let a = live.snapshot().entries.remove(0);
    assert_eq!(
        chats.detail_versioned("runtime-1", &a.id, a.detail_revision.as_deref()).unwrap().raw,
        "old body"
    );
    let value = json!([{"type":"content", "content":{"type":"text", "text":"new body"}}]);
    update(&live, json!({"sessionUpdate":"tool_call_update", "toolCallId":"race", "rawOutput":value}));
    assert!(matches!(
        chats.detail_versioned("runtime-1", &a.id, a.detail_revision.as_deref()),
        Err(ChatError::DetailChanged)
    ));
    let b = live.snapshot().entries.remove(0);
    assert_eq!(b.detail_format, None);
    let full = chats.detail_versioned("runtime-1", &b.id, b.detail_revision.as_deref()).unwrap();
    assert_eq!(serde_json::from_str::<serde_json::Value>(&full.raw).unwrap(), value);
    assert_eq!(full.copy, catch_domain::ChatDetailText::TextBlocks);
    assert_eq!(
        full.view,
        catch_domain::ChatDetailView::Blocks {
            blocks: vec![catch_domain::ChatDetailBlock::Text { text: "new body".into() }],
            render_raw: false,
        }
    );
}

#[test]
fn failed_preview_reservation_cannot_read_a_new_body_under_the_previous_version() {
    let (chats, live, _, _) = setup(Some("session"));
    update(&live, json!({"sessionUpdate":"tool_call_update", "toolCallId":"limit", "rawOutput":"A"}));
    let a = live.snapshot().entries.remove(0);
    let value = json!([{"type":"content", "content":{"type":"text", "text":"new body"}}]);
    let full = serde_json::to_string_pretty(&value).unwrap();
    let error = live
        .edit(|state| {
            state.bytes = crate::state::MEMORY_LIMIT - full.len() + 1;
            state
                .update(&json!({"sessionUpdate":"tool_call_update", "toolCallId":"limit", "rawOutput":value}))
        })
        .unwrap_err();
    assert!(error.to_string().contains("memory limit"));
    live.fail(error);
    assert_eq!(live.snapshot().phase, ChatPhase::Failed);
    // A rejected replacement must leave the published failed transcript fully readable.
    assert_eq!(chats.detail("runtime-1", &a.id).unwrap(), "A");
    assert_eq!(chats.detail_versioned("runtime-1", &a.id, a.detail_revision.as_deref()).unwrap().raw, "A");
    assert_eq!(live.snapshot().entries[0].detail_revision, a.detail_revision);
    assert_ne!(chats.detail("runtime-1", &a.id).unwrap(), full);
}

#[test]
fn live_tool_details_require_the_expected_revision() {
    let (chats, live, _, _) = setup(Some("session"));
    update(&live, json!({"sessionUpdate":"tool_call_update", "toolCallId":"versioned", "rawOutput":"body"}));
    assert!(matches!(
        chats.detail_versioned("runtime-1", "tool-versioned", None),
        Err(ChatError::DetailChanged)
    ));
}

#[test]
fn immutable_live_image_detail_uses_the_typed_image_projection() {
    let (chats, live, _, _) = setup(None);
    live.edit(|state| state.update(&json!({"sessionUpdate":"agent_message_chunk","content":{
        "type":"image", "mimeType":"image/png", "data":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    }}))).unwrap();
    let snapshot = live.snapshot();
    let image = snapshot.entries.iter().find(|entry| entry.kind == ChatKind::Image).unwrap();
    let detail = chats.detail_versioned("runtime-1", &image.id, None).unwrap();
    assert!(
        matches!(detail.view, catch_domain::ChatDetailView::Image { ref mime_type, data: catch_domain::ChatDetailText::Slice { .. } } if mime_type == "image/png")
    );
    assert_eq!(detail.copy, catch_domain::ChatDetailText::Raw);
    assert_eq!(detail.raw, chats.detail("runtime-1", &image.id).unwrap());
}
