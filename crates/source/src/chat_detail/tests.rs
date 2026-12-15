use super::*;
use serde_json::json;

#[test]
fn literal_details_cross_the_json_ipc_boundary_only_once() {
    let body = "x".repeat(64 * 1024);
    let image = json!({"type":"image","data":body}).to_string();
    let terminal = ChatTerminal { output_utf16: Some(body.len() as u32), exit_code: Some(0), signal: None };
    for (raw, format, terminal) in [
        (body.clone(), Some(ChatDetailFormat::Text), None),
        (body.clone(), None, None),
        (image, None, None),
        (format!("{body}\n\nexit"), Some(ChatDetailFormat::Text), Some(terminal)),
    ] {
        let baseline = serde_json::to_string(&raw).unwrap().len();
        let payload = serde_json::to_string(&project_tool(raw, format, terminal)).unwrap();
        assert!(payload.len() <= baseline + 256, "{} bytes over {baseline}", payload.len());
    }
}

#[test]
fn text_keeps_json_stdout_and_only_cuts_the_declared_terminal_prefix() {
    let output = "[{}]🌿\r\n";
    let raw = format!("{output}\n\n{{\"exit_code\":0}}");
    let terminal = ChatTerminal {
        output_utf16: Some(output.encode_utf16().count() as u32),
        exit_code: Some(0),
        signal: None,
    };
    let detail = project_tool(raw.clone(), Some(ChatDetailFormat::Text), Some(terminal.clone()));
    assert_eq!(detail.raw, raw);
    assert_eq!(copied(&detail), output);
    assert_eq!(
        detail.view,
        ChatDetailView::Text {
            text: ChatDetailText::Prefix { utf16: output.encode_utf16().count() as u32 },
            terminal: Some(terminal)
        }
    );
    for boundary in [None, Some(0), Some(u32::MAX)] {
        let terminal = ChatTerminal { output_utf16: boundary, exit_code: None, signal: None };
        assert_eq!(
            copied(&project_tool(raw.clone(), Some(ChatDetailFormat::Text), Some(terminal))),
            if boundary == Some(0) { "" } else { &raw }
        );
    }
}

#[test]
fn declared_blocks_preserve_whitespace_and_source_policy() {
    let raw = r#"[{"type":"text","text":" a\r\n"},{"type":"content","content":{"type":"text","text":"```json\n{}\n```"}}]"#;
    let detail = project_tool(raw.into(), None, None);
    assert_eq!(copied(&detail), " a\r\n\n\n```json\n{}\n```");
    assert!(matches!(detail.view, ChatDetailView::Blocks { render_raw: false, .. }));
    let raw = r#"[{"type":"input_text","text":"source"}]"#;
    assert_eq!(copied(&project_tool(raw.into(), None, None)), raw);
    assert_eq!(copied(&project_tool(raw.into(), Some(ChatDetailFormat::SourceTextBlocks), None)), "source");
}

#[test]
fn mixed_diffs_and_unknowns_keep_original_copy_and_typed_rendering() {
    let raw = json!([{"type":"diff","path":"x","newText":"new"}, {"type":"text","text":"body"}, {"type":"future","x":1}]).to_string();
    let detail = project_tool(raw.clone(), None, None);
    assert_eq!(copied(&detail), raw);
    assert_eq!(
        detail.view,
        ChatDetailView::Blocks {
            render_raw: false,
            blocks: vec![
                ChatDetailBlock::FileDiff { path: "x".into(), old_text: None, new_text: "new".into() },
                ChatDetailBlock::Text { text: "body".into() },
                ChatDetailBlock::Unknown { json: r#"{"type":"future","x":1}"#.into() },
            ]
        }
    );
}

#[test]
fn raw_fallback_and_primitive_arrays_preserve_turn_diffs() {
    for raw in ["invalid", "[]", "{}", "null", "\"literal\""] {
        let detail = project_tool(raw.into(), None, None);
        assert_eq!(copied(&detail), raw);
        assert_eq!(detail.view, ChatDetailView::Raw);
    }
    let raw = r#"[null,{"type":"diff","path":"x","oldText":"old","newText":"new"}]"#;
    let detail = project_tool(raw.into(), None, None);
    let ChatDetailView::Blocks { ref blocks, render_raw } = detail.view else { panic!("blocks") };
    assert!(render_raw);
    assert!(matches!(blocks[1], ChatDetailBlock::FileDiff { .. }));
    assert_eq!(copied(&detail), raw);
}

#[test]
fn corpus_matches_independently_authored_display_and_copy_expectations() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/conversation-content");
    let read = |path: &std::path::Path| {
        serde_json::from_str::<Value>(&std::fs::read_to_string(path).unwrap()).unwrap()
    };
    let manifest = read(&root.join("manifest.json"));
    for (cases, channels) in [("historyCases", &["source", "archive"][..]), ("replayCases", &["rows"][..])] {
        for case in manifest[cases].as_array().unwrap() {
            let expected = read(&root.join(case["expected"].as_str().unwrap()));
            for channel in channels {
                for row in expected[*channel].as_array().unwrap() {
                    if row["entry"]["kind"] != "tool" || row["detail"].is_null() {
                        continue;
                    }
                    assert_corpus_row(row, &case["id"], channel);
                }
            }
        }
    }
}

#[test]
fn literal_json_and_declared_diff_shapes_are_never_guessed() {
    for raw in [r#"[{"type":"text","text":"body"}]"#, r#"[{"type":"diff","path":"x","newText":"new"}]"#] {
        let detail = project_tool(raw.into(), Some(ChatDetailFormat::Text), None);
        assert_eq!(copied(&detail), raw);
        assert_eq!(detail.view, ChatDetailView::Text { text: ChatDetailText::Raw, terminal: None });
    }
    let raw = json!([
        {"type":"diff","path":"x","oldText":null,"newText":"new"},
        {"type":"diff","path":"same","oldText":"same","newText":"same"},
        {"type":"diff","path":"bad","oldText":2,"newText":"new"},
        {"type":"diff","path":"bad","newText":2},
        [],
    ])
    .to_string();
    let detail = project_tool(raw.clone(), None, None);
    assert_eq!(copied(&detail), raw);
    let ChatDetailView::Blocks { blocks, render_raw } = detail.view else { panic!("blocks") };
    assert!(!render_raw);
    assert!(matches!(blocks[0], ChatDetailBlock::FileDiff { old_text: None, .. }));
    assert!(matches!(blocks[1], ChatDetailBlock::FileDiff { .. }));
    assert!(blocks[2..].iter().all(|block| matches!(block, ChatDetailBlock::Unknown { .. })));
    assert_eq!(
        copied(&project_tool(r#"[{"type":"text","text":""},{"type":"text","text":""}]"#.into(), None, None)),
        "\n\n"
    );
}

fn assert_corpus_row(row: &Value, case: &Value, channel: &str) {
    let raw = row["detail"]["raw"].as_str().unwrap();
    let detail = project_tool(
        raw.into(),
        serde_json::from_value(row["entry"]["detail_format"].clone()).unwrap(),
        serde_json::from_value(row["entry"]["terminal"].clone()).unwrap(),
    );
    assert_eq!(json!(copied(&detail)), row["copy_text"], "{case} {channel}");
    if let Some(raw_copy) = row.get("raw_copy_text") {
        assert_eq!(json!(detail.raw), *raw_copy);
    }
    let (texts, diffs) = rendered(detail);
    assert_eq!(
        json!(texts),
        row.get("full_texts").cloned().unwrap_or_else(|| json!([raw])),
        "{case} {channel}"
    );
    assert_eq!(json!(diffs), row.get("diffs").cloned().unwrap_or_else(|| json!([])));
}

fn rendered(detail: ChatDetail) -> (Vec<String>, Vec<Value>) {
    match detail.view {
        ChatDetailView::Text { text, .. } => (vec![resolved(&detail.raw, &text)], vec![]),
        ChatDetailView::Image { .. } | ChatDetailView::InvalidImage { .. } => panic!("tool detail"),
        ChatDetailView::Raw => (vec![detail.raw], vec![]),
        ChatDetailView::Blocks { blocks, render_raw } => {
            let mut texts = vec![];
            let mut diffs = vec![];
            if render_raw {
                texts.push(detail.raw);
            } else {
                for block in blocks {
                    match block {
                        ChatDetailBlock::Text { text } => texts.push(text),
                        ChatDetailBlock::Unknown { json } => texts.push(json),
                        ChatDetailBlock::FileDiff { path, old_text, new_text } => diffs.push(
                            json!({"path":path,"oldText":old_text.unwrap_or_default(),"newText":new_text}),
                        ),
                    }
                }
            }
            (texts, diffs)
        }
    }
}

fn copied(detail: &ChatDetail) -> String {
    if detail.copy == ChatDetailText::TextBlocks {
        let ChatDetailView::Blocks { blocks, .. } = &detail.view else {
            panic!("text blocks without a blocks view")
        };
        let texts = blocks.iter().map(|block| match block {
            ChatDetailBlock::Text { text } => text.as_str(),
            _ => panic!("text blocks copy over a non-text block"),
        });
        return texts.collect::<Vec<_>>().join("\n\n");
    }
    resolved(&detail.raw, &detail.copy)
}

#[test]
fn nontext_copy_uses_the_prefix_and_references_never_split_a_scalar() {
    let prefix = r#"[{"type":"text","text":"body"}]"#;
    for (raw, units, expected) in [
        ("abc".to_owned(), 1, "a"),
        (format!("{prefix}footer"), prefix.len() as u32, "body"),
        (prefix.to_owned(), 1, "["),
        ("A🌿tail".to_owned(), 2, "A"),
    ] {
        let terminal = ChatTerminal { output_utf16: Some(units), exit_code: None, signal: None };
        let detail = project_tool(raw.clone(), None, Some(terminal));
        assert_eq!(copied(&detail), expected);
        assert_eq!(detail.raw, raw);
    }
    let terminal = ChatTerminal { output_utf16: Some(2), exit_code: None, signal: None };
    let detail = project_tool("A🌿tail".into(), Some(ChatDetailFormat::Text), Some(terminal));
    assert_eq!(detail.copy, ChatDetailText::Prefix { utf16: 1 });
}

pub(super) fn resolved(raw: &str, text: &ChatDetailText) -> String {
    match text {
        ChatDetailText::Raw => raw.to_owned(),
        ChatDetailText::Prefix { utf16 } => {
            String::from_utf16(&raw.encode_utf16().take(*utf16 as usize).collect::<Vec<_>>()).unwrap()
        }
        ChatDetailText::Slice { start_utf16, end_utf16 } => String::from_utf16(
            &raw.encode_utf16()
                .skip(*start_utf16 as usize)
                .take((end_utf16 - start_utf16) as usize)
                .collect::<Vec<_>>(),
        )
        .unwrap(),
        ChatDetailText::Owned { text } => text.clone(),
        ChatDetailText::TextBlocks => panic!("text blocks resolve against the view"),
    }
}

#[test]
fn unknown_blocks_show_their_source_text_and_text_only_copy_references_the_view() {
    let raw = r#"[ {"z":1, "a":[1.0, 1e21]} , {"type":"text","text":"body"} ]"#;
    let detail = project_tool(raw.into(), None, None);
    let ChatDetailView::Blocks { ref blocks, .. } = detail.view else { panic!("blocks") };
    assert_eq!(blocks[0], ChatDetailBlock::Unknown { json: r#"{"z":1, "a":[1.0, 1e21]}"#.into() });
    assert_eq!(copied(&detail), raw);

    let raw = r#"[{"type":"text","text":"a"},{"type":"content","content":{"type":"text","text":"b"}}]"#;
    let detail = project_tool(raw.into(), None, None);
    assert_eq!(detail.copy, ChatDetailText::TextBlocks);
    assert_eq!(copied(&detail), "a\n\nb");
}

fn project_tool(raw: String, format: Option<ChatDetailFormat>, terminal: Option<ChatTerminal>) -> ChatDetail {
    project(raw, format, terminal, false)
}
