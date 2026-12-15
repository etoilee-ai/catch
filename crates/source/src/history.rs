//! Helpers for the ephemeral history path, separate from the archive whitelist.

use catch_domain::{
    ChatDetailFormat, ChatEntry, ChatImage, ChatImageSender, ChatKind, ChatTool, ChatToolKind, ContextOrigin,
    Event, HistoryItem, ParsedRecord,
};
use serde_json::Value;

mod image_header;
mod retention;
use image_header::validate_image;
pub use retention::{DetailMode, FullDetail, ListDetail, list_items};

/// Maximum raw bytes in one history record or detail read.
pub const MAX_RECORD_BYTES: usize = 64 * 1024 * 1024;

pub fn item(id: impl Into<String>, kind: ChatKind, text: String) -> HistoryItem {
    HistoryItem {
        logical_id: None,
        entry: ChatEntry {
            id: id.into(),
            source_aliases: Default::default(),
            message_id: None,
            kind,
            title: String::new(),
            text,
            status: String::new(),
            detail_bytes: 0,
            preview_truncated: None,
            detail_revision: None,
            detail_format: None,
            terminal: None,
            has_file_diff: None,
            image: None,
            reply_stage: None,
            tool: None,
            notice: None,
            unavailable_bytes: 0,
            paths: Vec::new(),
            at: None,
        },
        detail: None,
    }
}

/// Only explicit protocol categories and known tool names establish an action. A free-form
/// provider title may contain a whole script, so it is never used to infer an action.
pub fn tool_metadata(name: &str, kind: Option<&str>, input: &Value, paths: &[String]) -> ChatTool {
    use ChatToolKind::*;
    let kind = match kind {
        Some("read") => Read,
        Some("edit") => Edit,
        Some("delete") => Delete,
        Some("move") => Move,
        Some("search") => Search,
        Some("execute") => Execute,
        Some("think") => Think,
        Some("fetch") => Fetch,
        Some("switch_mode") => SwitchMode,
        Some(_) => Other,
        None => match name {
            "Read" | "read_file" => Read,
            "Write" | "Edit" | "MultiEdit" | "NotebookEdit" | "apply_patch" => Edit,
            "Bash" | "exec_command" | "shell" | "shell_command" | "local_shell_call" => Execute,
            "Glob" | "Grep" | "search" => Search,
            "WebFetch" | "WebSearch" => Fetch,
            _ => Other,
        },
    };
    ChatTool {
        kind,
        name: (!name.is_empty()).then(|| name.to_owned()),
        command: input["command"].as_str().or_else(|| input["cmd"].as_str()).map(str::to_owned).or_else(
            || {
                // JSON preserves argv boundaries without inventing shell quoting.
                input["command"]
                    .as_array()
                    .filter(|argv| argv.iter().all(Value::is_string))
                    .map(|_| input["command"].to_string())
            },
        ),
        target: ["file_path", "notebook_path", "path", "url"]
            .iter()
            .find_map(|key| input[key].as_str().map(str::to_owned))
            .or_else(|| paths.first().cloned()),
    }
}

pub fn image(
    id: String,
    sender: ChatImageSender,
    message_id: Option<String>,
    content: Option<(&str, &str)>,
    unavailable_bytes: u32,
) -> HistoryItem {
    image_for::<FullDetail>(id, sender, message_id, content, unavailable_bytes)
}

pub fn image_for<M: DetailMode>(
    id: String,
    sender: ChatImageSender,
    message_id: Option<String>,
    content: Option<(&str, &str)>,
    unavailable_bytes: u32,
) -> HistoryItem<M::Body> {
    let mut row = item(id, ChatKind::Image, String::new()).map_detail(|body| M::capture(|| body));
    row.entry.image = Some(ChatImage { sender, message_id, tool_id: None });
    row.entry.unavailable_bytes = unavailable_bytes;
    if let Some((mime, data)) = content {
        match validate_image(mime, data) {
            Ok(()) => {
                // Validated MIME and standard base64 contain no JSON escapes. Count the exact
                // framing without allocating or serializing the encoded image for the list.
                row.entry.detail_bytes =
                    (r#"{"type":"image","mimeType":"","data":""}"#.len() + mime.len() + data.len()) as u32;
                row.detail = Some(M::capture(|| {
                    serde_json::json!({ "type": "image", "mimeType": mime, "data": data }).to_string()
                }));
            }
            Err(status) => {
                row.entry.status = status.into();
                row.entry.unavailable_bytes = data.len().min(u32::MAX as usize) as u32;
            }
        }
    }
    row
}

/// Attachments in one source record can use the exact logical ID emitted for its text entry.
pub fn message_id<D>(rows: &[HistoryItem<D>], sender: ChatImageSender) -> Option<String> {
    let kind = match sender {
        ChatImageSender::User => ChatKind::User,
        ChatImageSender::Assistant => ChatKind::Assistant,
    };
    rows.iter().find(|row| row.entry.kind == kind).map(|row| row.entry.id.clone())
}

pub fn facts(record: ParsedRecord, id: &str) -> Vec<HistoryItem> {
    record
        .events
        .into_iter()
        .enumerate()
        .filter_map(|(index, event)| {
            let id = format!("{id}/{index}");
            Some(match event {
                Event::Prompt { text } => item(id, ChatKind::User, text),
                Event::Context { text, origin: ContextOrigin::Relay } => item(id, ChatKind::Context, text),
                Event::Context { text, origin: ContextOrigin::Task } => item(id, ChatKind::Task, text),
                Event::ImagePrompt => item(id, ChatKind::User, String::new()),
                Event::Reply { text } => {
                    let mut row = item(id, ChatKind::Assistant, text);
                    row.entry.reply_stage = record.reply_stage;
                    row
                }
                Event::ToolCall { name, target, writes } => {
                    let mut row = item(id, ChatKind::Tool, target.unwrap_or_default());
                    row.entry.title = name;
                    row.entry.paths = writes.into_iter().collect();
                    row
                }
                Event::FileWritten { path, .. } => {
                    let mut row = item(id, ChatKind::Notice, path.clone());
                    row.entry.paths.push(path);
                    row
                }
                Event::Interrupted => item(id, ChatKind::Notice, "Interrupted".into()),
                _ => return None,
            })
        })
        .collect()
}

/// Original lengths survive stripping. Do not count the marker's hash or copied prefix as output.
pub fn unavailable(value: &Value) -> u32 {
    removed_bytes(value).unwrap_or_default()
}

/// Presence is separate from byte count: even an empty removed string is not readable detail.
pub fn removed_bytes(value: &Value) -> Option<u32> {
    if let Some(bytes) = crate::json::archive_marker_len(value) {
        return Some(bytes.min(u32::MAX.into()) as u32);
    }
    match value {
        Value::Array(a) => a.iter().filter_map(removed_bytes).reduce(u32::saturating_add),
        Value::Object(o) => o.values().filter_map(removed_bytes).reduce(u32::saturating_add),
        _ => None,
    }
}

pub(crate) fn block_text(value: &Value, format: Option<ChatDetailFormat>) -> Option<&str> {
    match value["type"].as_str() {
        Some("content") if value["content"]["type"] == "text" => value["content"]["text"].as_str(),
        Some("text") => value["text"].as_str(),
        Some("input_text") if format == Some(ChatDetailFormat::SourceTextBlocks) => value["text"].as_str(),
        _ => None,
    }
}

pub struct Preview {
    pub text: String,
    pub truncated: bool,
}

/// Inspect at most 2,001 scalars, retaining only the bounded tail.
pub fn text_tail(chars: impl DoubleEndedIterator<Item = char>) -> Preview {
    let mut chars = chars.rev();
    let tail = chars.by_ref().take(2000).collect::<String>();
    Preview { text: tail.chars().rev().collect(), truncated: chars.next().is_some() }
}

/// Decode explicit text blocks before bounding the preview, without copying the whole text body.
pub fn preview(value: &Value, serialized: &str) -> Preview {
    preview_with_format(value, serialized, None)
}

fn preview_with_format(value: &Value, serialized: &str, format: Option<ChatDetailFormat>) -> Preview {
    let Some(blocks) = value.as_array().filter(|blocks| {
        !blocks.is_empty() && blocks.iter().all(|block| block_text(block, format).is_some())
    }) else {
        return text_tail(value.as_str().unwrap_or(serialized).chars());
    };
    let chars = blocks.iter().enumerate().flat_map(|(index, block)| {
        let separator = if index == 0 { "" } else { "\n\n" };
        separator.chars().chain(block_text(block, format).expect("all blocks were verified as text").chars())
    });
    text_tail(chars)
}

/// Strings are source text; only the provider's actual arrays carry structured diff blocks.
pub fn detail(row: &mut HistoryItem, value: &Value) {
    detail_for::<FullDetail>(row, value);
}

/// Only an actual source output array establishes the additional native text-block policy.
pub fn source_text_blocks(row: &mut HistoryItem, value: &Value) {
    source_text_blocks_for::<FullDetail>(row, value);
}

pub fn detail_for<M: DetailMode>(row: &mut HistoryItem<M::Body>, value: &Value) {
    detail_for_record::<M>(row, value, true);
}

/// Only verified archive records interpret removal markers; raw marker-shaped objects are data.
pub fn detail_for_record<M: DetailMode>(row: &mut HistoryItem<M::Body>, value: &Value, archived: bool) {
    detail_with_format::<M>(row, value, None, archived);
}

pub fn source_text_blocks_for<M: DetailMode>(row: &mut HistoryItem<M::Body>, value: &Value) {
    let format = value.as_array().and_then(|blocks| {
        blocks
            .iter()
            .any(|block| block["type"] == "input_text" && block["text"].is_string())
            .then_some(ChatDetailFormat::SourceTextBlocks)
    });
    detail_with_format::<M>(row, value, format, true);
}

fn detail_with_format<M: DetailMode>(
    row: &mut HistoryItem<M::Body>,
    value: &Value,
    format: Option<ChatDetailFormat>,
    archived: bool,
) {
    let removed = if archived { removed_bytes(value) } else { None };
    row.entry.unavailable_bytes = removed.unwrap_or_default();
    if removed.is_some() {
        return;
    }
    // Structured fallback previews still need their JSON representation; ordinary text is
    // borrowed until a full-detail caller explicitly asks to retain it.
    let text =
        value.as_str().map_or_else(|| std::borrow::Cow::Owned(value.to_string()), std::borrow::Cow::Borrowed);
    row.entry.detail_format = if value.is_string() { Some(ChatDetailFormat::Text) } else { format };
    row.entry.has_file_diff =
        if value.is_string() { Some(false) } else { has_file_diff(value).then_some(true) };
    row.entry.detail_bytes = text.len().min(u32::MAX as usize) as u32;
    let preview = preview_with_format(value, &text, row.entry.detail_format);
    row.entry.text = preview.text;
    row.entry.preview_truncated = Some(preview.truncated);
    row.detail = Some(M::capture(|| text.into_owned()));
}

pub fn has_file_diff(value: &Value) -> bool {
    value.as_array().is_some_and(|blocks| {
        blocks.iter().any(|block| {
            file_diff(block).is_some_and(|(_, old, new)| old != Some(new))
                || crate::chat_detail::patch::hunks(block).is_some_and(|hunks| hunks.iter().any(|h| {
                    matches!(h, catch_domain::ChatDetailBlock::FileDiff { old_text, new_text, .. } if old_text.as_ref() != Some(new_text))
                }))
        })
    })
}

pub(crate) fn file_diff(value: &Value) -> Option<(&str, Option<&str>, &str)> {
    if value["type"] != "diff" || !(value["oldText"].is_null() || value["oldText"].is_string()) {
        return None;
    }
    Some((value["path"].as_str()?, value["oldText"].as_str(), value["newText"].as_str()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn raw_tool_objects_remain_readable_while_archive_markers_report_removed_bytes() {
        let mut value = serde_json::json!([
            {"type":"text", "text":"Visible output"},
            {"type": crate::stripped(&serde_json::json!("image")), "value":"Original output"}
        ]);
        let mut raw = item("raw", ChatKind::Tool, String::new());
        detail_for_record::<FullDetail>(&mut raw, &value, false);
        assert_eq!(raw.entry.unavailable_bytes, 0);
        assert!(raw.entry.text.contains("Visible output"));
        assert_eq!(serde_json::from_str::<Value>(raw.detail.as_ref().unwrap()).unwrap(), value);
        crate::strip_strings(&mut value);
        let mut archived = item("archived", ChatKind::Tool, String::new());
        detail_for_record::<FullDetail>(&mut archived, &value, true);
        assert!(archived.entry.unavailable_bytes > 0);
        assert!(archived.detail.is_none());
    }

    #[test]
    fn unavailable_counts_only_complete_markers_and_reads_legacy_cuts() {
        let raw = serde_json::json!({"note":{"$stripped":{"len":999999,"xxh3":"0123456789abcdef"}}});
        let mut archive = raw;
        crate::strip_strings(&mut archive);
        assert_eq!(removed_bytes(&archive), Some(16));
        let cut = serde_json::json!({"$cut":{"len":4096,"xxh3":"0123456789abcdef","head":"retained prefix"}});
        assert_eq!(removed_bytes(&cut), Some(4096));
        assert_eq!(removed_bytes(&crate::stripped(&serde_json::json!(""))), Some(0));
        for value in [
            serde_json::json!({"$stripped":{"len":10}}),
            serde_json::json!({"$stripped":{"len":10,"xxh3":"not a hash"}}),
            serde_json::json!({"$stripped":{"len":10,"xxh3":"0123456789abcdef"},"extra":true}),
        ] {
            assert_eq!(removed_bytes(&value), None);
        }
    }

    #[test]
    fn preview_cut_is_an_explicit_unicode_scalar_fact() {
        for text in ["中文🌿\r\n".into(), "界".repeat(1999), "界".repeat(2000), "界".repeat(2001)] {
            let mut row = item("tool", ChatKind::Tool, String::new());
            detail(&mut row, &serde_json::json!(text));
            let entry = serde_json::to_value(&row.entry).unwrap();
            assert_eq!(entry["preview_truncated"], text.chars().count() > 2000);
            assert_eq!(row.detail.as_deref(), Some(text.as_str()));
        }
        for value in [
            serde_json::json!([{"type":"text", "text":"短🌿\r\n"}]),
            serde_json::json!([{"type":"future", "text":"unknown"}]),
            serde_json::json!([{"type":"text", "text":"known"}, {"type":"future"}]),
        ] {
            let mut row = item("tool", ChatKind::Tool, String::new());
            detail(&mut row, &value);
            assert_eq!(serde_json::to_value(&row.entry).unwrap()["preview_truncated"], false);
        }
        let blocks =
            serde_json::json!([{"type":"text", "text":"a"}, {"type":"text", "text":"界".repeat(1998)}]);
        let mut row = item("tool", ChatKind::Tool, String::new());
        detail(&mut row, &blocks);
        assert_eq!(row.entry.text, "\n\n".to_owned() + &"界".repeat(1998));
        assert_eq!(serde_json::to_value(&row.entry).unwrap()["preview_truncated"], true);
    }

    #[test]
    fn readable_text_previews_use_explicit_blocks_without_changing_the_full_source_detail() {
        for blocks in [
            serde_json::json!([{"type":"content", "content":{"type":"text", "text":"Exit code 9\nerror"}}]),
            serde_json::json!([{"type":"text", "text":"Exit code 9\nerror"}]),
        ] {
            let mut row = item("tool/failed", ChatKind::Tool, String::new());
            detail(&mut row, &blocks);
            assert_eq!(
                row.entry.text, "Exit code 9\nerror",
                "source text preview must be decoded before truncation (docs/agent-format-drift.md)"
            );
            assert_eq!(row.detail.as_deref(), Some(blocks.to_string().as_str()));
            assert_eq!(row.entry.detail_format, None);
        }
    }

    #[test]
    fn source_strings_are_text_even_when_they_look_like_diff_blocks() {
        let blocks = serde_json::json!([{
            "type":"diff", "path":"/qa/not-written", "oldText":"old", "newText":"new"
        }]);
        let stdout = blocks.to_string();
        let mut row = item("tool/one", ChatKind::Tool, String::new());
        detail(&mut row, &Value::String(stdout.clone()));
        assert_eq!(
            row.entry.has_file_diff,
            Some(false),
            "source stdout must not invent a file diff (docs/agent-format-drift.md)"
        );
        assert_eq!(row.entry.detail_format, Some(catch_domain::ChatDetailFormat::Text));
        assert_eq!(row.detail.as_deref(), Some(stdout.as_str()));
        assert_eq!(row.entry.text, stdout);
        detail(&mut row, &blocks);
        assert_eq!(row.entry.detail_format, None);
        assert_eq!(row.entry.has_file_diff, Some(true));
    }

    #[test]
    fn verified_source_blocks_join_before_the_unicode_preview_bound() {
        let first = "discarded".to_owned() + &"界".repeat(2100);
        let last = "\r\nlast 😀";
        let blocks = serde_json::json!([
            {"type":"input_text", "text":first},
            {"type":"text", "text":last}
        ]);
        let mut row = item("source", ChatKind::Tool, String::new());
        source_text_blocks(&mut row, &blocks);
        assert_eq!(row.entry.detail_format, Some(ChatDetailFormat::SourceTextBlocks));
        assert_eq!(row.entry.text.chars().count(), 2000);
        assert!(row.entry.text.ends_with(&format!("\n\n{last}")));
        assert!(!row.entry.text.contains("discarded"));
        assert_eq!(row.detail.as_deref(), Some(blocks.to_string().as_str()));
        assert_eq!(row.entry.detail_bytes as usize, blocks.to_string().len());
    }

    #[test]
    fn command_metadata_preserves_shell_text_and_argument_boundaries() {
        for (input, expected) in [
            (serde_json::json!({"command":"echo 'two words'"}), "echo 'two words'"),
            (serde_json::json!({"cmd":"echo 'two words'"}), "echo 'two words'"),
            (
                serde_json::json!({"command":["/usr/bin/zsh", "-lc", "echo 'two words'"]}),
                r#"["/usr/bin/zsh","-lc","echo 'two words'"]"#,
            ),
        ] {
            assert_eq!(tool_metadata("exec_command", None, &input, &[]).command.as_deref(), Some(expected));
        }
    }

    #[test]
    fn oversized_images_keep_metadata_without_an_expandable_payload() {
        let data = "A".repeat(image_header::MAX_IMAGE_DATA + 1);
        let row =
            image("one".into(), ChatImageSender::User, Some("user".into()), Some(("image/png", &data)), 0);
        assert!(row.detail.is_none());
        assert_eq!(row.entry.status, "too_large");
        assert_eq!(row.entry.detail_bytes, 0);
        assert_eq!(row.entry.unavailable_bytes as usize, data.len());
        assert_eq!(row.entry.image.unwrap().message_id.as_deref(), Some("user"));
    }

    #[test]
    fn tiny_encoded_pngs_are_rejected_if_their_edge_or_pixel_count_is_too_large() {
        // Synthetic PNGs whose IHDR claims 25,000×25,000 and 6,000×6,000 pixels respectively.
        for data in [
            "iVBORw0KGgoAAAANSUhEUgAAYagAAGGoCAIAAABHsjxKAAAADElEQVR4nGNQilwCAAHAASCTVdflAAAAAElFTkSuQmCC",
            "iVBORw0KGgoAAAANSUhEUgAAF3AAABdwCAIAAABsNhAUAAAADElEQVR4nGNQilwCAAHAASCTVdflAAAAAElFTkSuQmCC",
        ] {
            let row = image("one".into(), ChatImageSender::User, None, Some(("image/png", data)), 0);
            assert!(row.detail.is_none());
            assert_eq!(row.entry.status, "too_large");
        }
    }

    #[test]
    fn invalid_image_metadata_remains_an_attachment_with_a_reason() {
        let row = image("one".into(), ChatImageSender::User, None, Some(("image/png", "AA==")), 0);
        assert!(row.detail.is_none());
        assert_eq!(row.entry.status, "malformed_image");
    }
}
