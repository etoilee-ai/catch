//! Direct source history and archive-only facts share one renderer, never one persistence path.

use catch_domain::{ChatImageSender, ChatKind, HistoryItem};
use catch_source::HistoryBranchOrigin;
use catch_source::history::{
    DetailMode, FullDetail, ListDetail, detail_for_record, facts, image_for, item, message_id, unavailable,
};
use serde_json::Value;

mod identity;
use identity::{identify, tool_id};

pub(super) fn read(record: &str, id: &str) -> Vec<HistoryItem> {
    read_scoped::<FullDetail>(record, id, false, false)
}

pub(super) fn read_archived(record: &str, id: &str) -> Vec<HistoryItem> {
    read_scoped::<FullDetail>(record, id, false, true)
}

pub(super) fn read_branch(record: &str, id: &str, archived: bool) -> Vec<HistoryItem> {
    read_scoped::<FullDetail>(record, id, true, archived)
}

pub(super) fn branch_origin(record: &str) -> Option<HistoryBranchOrigin> {
    let value: Value = serde_json::from_str(record).ok()?;
    if value["isSidechain"] != true {
        return None;
    }
    let id = value["agentId"].as_str()?;
    let session_id = value["sessionId"].as_str()?;
    if id.trim().is_empty() || session_id.trim().is_empty() || id == session_id {
        return None;
    }
    Some(HistoryBranchOrigin { id: id.to_owned(), session_id: session_id.to_owned(), label: None })
}

pub(super) fn list(record: &str, id: &str, archived: bool) -> Vec<HistoryItem<()>> {
    if archived {
        catch_source::history::list_items(read_scoped::<FullDetail>(record, id, false, true), true)
    } else {
        read_scoped::<ListDetail>(record, id, false, false)
    }
}

fn read_scoped<M: DetailMode>(
    record: &str,
    id: &str,
    sidechain: bool,
    archived: bool,
) -> Vec<HistoryItem<M::Body>> {
    let Ok(value) = serde_json::from_str::<Value>(record) else {
        return Vec::new();
    };
    if (value["isSidechain"] == true) != sidechain {
        return Vec::new();
    }
    let mut rows: Vec<_> = facts(crate::parse_record(record), id)
        .into_iter()
        .map(|row| row.map_detail(|body| M::capture(|| body)))
        .collect();
    // The parser owns classification of human words; rich tool bodies never become prompts.
    rows.retain(|r| r.entry.kind != ChatKind::Tool);
    let queued = value["type"] == "attachment" && crate::user_text::human_queued(&value["attachment"]);
    let image_sender = match value["type"].as_str() {
        Some("attachment") if queued => Some(ChatImageSender::User),
        Some("user") if value.as_object().is_some_and(crate::user_text::by_user) => {
            Some(ChatImageSender::User)
        }
        Some("assistant") => Some(ChatImageSender::Assistant),
        _ => None,
    };
    // Diagnostic records such as `api-request-blob` copy earlier blocks under `message`; only
    // conversation records own them, or a finished tool call would reappear as pending.
    let content = match value["type"].as_str() {
        Some("user" | "assistant") => &value["message"]["content"],
        _ if queued => &value["attachment"]["prompt"],
        _ => &Value::Null,
    };
    if (queued || value["type"] == "user" && value.as_object().is_some_and(crate::user_text::by_user))
        && let Some(text) = crate::user_text::content_text(content, !queued)
        && let Some(command) = crate::user_text::local_command(&text)
    {
        // Local controls belong to operation history, separate from model requests and turns.
        let row = item(format!("{id}/0"), ChatKind::Notice, command);
        rows.push(row.map_detail(|body| M::capture(|| body)));
    }
    for (index, block) in content.as_array().into_iter().flatten().enumerate() {
        match block["type"].as_str() {
            Some("tool_use") => {
                let mut row =
                    item(tool_id(block["id"].as_str().unwrap_or(id)), ChatKind::Tool, String::new())
                        .map_detail(|body| M::capture(|| body));
                row.entry.title = block["name"].as_str().unwrap_or_default().into();
                row.entry.status = "pending".into();
                let input = &block["input"];
                row.entry.paths = input["file_path"]
                    .as_str()
                    .or_else(|| input["path"].as_str())
                    .map(str::to_owned)
                    .into_iter()
                    .collect();
                row.entry.tool = Some(catch_source::history::tool_metadata(
                    &row.entry.title,
                    None,
                    input,
                    &row.entry.paths,
                ));
                detail_for_record::<M>(&mut row, input, archived);
                rows.push(row);
            }
            Some("tool_result") => {
                tool_result::<M>(&mut rows, block, &format!("{id}/tool-result/{index}"), archived);
            }
            Some("image") => {
                if let Some(sender) = image_sender {
                    let source = &block["source"];
                    let content = source["media_type"].as_str().zip(source["data"].as_str());
                    rows.push(image_for::<M>(
                        format!("{id}/image/{index}"),
                        sender,
                        message_id(&rows, sender),
                        content,
                        unavailable(source),
                    ));
                }
            }
            _ => {}
        }
    }
    identify(&mut rows, &value, id);
    rows
}

fn tool_result<M: DetailMode>(rows: &mut Vec<HistoryItem<M::Body>>, block: &Value, id: &str, archived: bool) {
    let mut row = item(tool_id(block["tool_use_id"].as_str().unwrap_or(id)), ChatKind::Tool, String::new())
        .map_detail(|body| M::capture(|| body));
    row.entry.status = if block["is_error"] == true { "failed" } else { "completed" }.into();
    let content = &block["content"];
    let Some(parts) = content.as_array().filter(|parts| parts.iter().any(|part| image_part(part, archived)))
    else {
        detail_for_record::<M>(&mut row, content, archived);
        rows.push(row);
        return;
    };
    // Only the provider's explicit image blocks leave text output; stdout is never parsed by shape.
    let output: Vec<_> = parts.iter().filter(|part| !image_part(part, archived)).cloned().collect();
    if !output.is_empty() {
        detail_for_record::<M>(&mut row, &Value::Array(output), archived);
    }
    let owner = row.entry.id.clone();
    rows.push(row);
    for (index, part) in parts.iter().enumerate().filter(|(_, part)| image_part(part, archived)) {
        let source = &part["source"];
        let mut row = image_for::<M>(
            format!("{id}/image/{index}"),
            ChatImageSender::Assistant,
            None,
            source["media_type"].as_str().zip(source["data"].as_str()),
            unavailable(source),
        );
        row.entry.image.as_mut().expect("image metadata").tool_id = Some(owner.clone());
        rows.push(row);
    }
}

fn image_part(part: &Value, archived: bool) -> bool {
    let kind = &part["type"];
    // Nested tool output is reduced recursively; only the exact explicit type's marker counts.
    kind == "image"
        || (archived
            && kind[catch_source::STRIPPED]["len"] == 5
            && catch_source::marker_hash(kind) == Some(catch_source::marker_hash_of("image")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use catch_domain::ChatReplyStage;

    #[test]
    fn oversized_tool_owners_are_bounded_and_match_calls_results_and_images() {
        let owner = "x".repeat(1024 * 1024);
        let call = serde_json::json!({"type":"assistant", "message":{"content":[{
            "type":"tool_use", "id":owner, "name":"Read", "input":{}
        }]}})
        .to_string();
        let result = serde_json::json!({"type":"user", "message":{"content":[{
            "type":"tool_result", "tool_use_id":owner,
            "content": (0..1024).map(|_| serde_json::json!({"type":"image", "source":{}})).collect::<Vec<_>>()
        }]}})
        .to_string();
        let call_id = read(&call, "call")[0].entry.id.clone();
        assert!(call_id.len() < 128);
        for (record, archived) in [(&result, false), (&crate::archive_record(&result), true)] {
            let rows = if archived { read_archived(record, "result") } else { read(record, "result") };
            assert_eq!(rows.iter().filter(|row| row.entry.kind == ChatKind::Image).count(), 1024);
            assert!(rows.iter().all(|row| row.entry.id.len() < 128));
            assert_eq!(rows[0].entry.id, call_id);
            assert!(
                rows.iter()
                    .filter_map(|row| row.entry.image.as_ref())
                    .all(|image| { image.tool_id.as_deref() == Some(call_id.as_str()) })
            );
        }
    }

    #[test]
    fn oversized_native_identity_is_not_copied_into_image_keys() {
        let mut rows: Vec<_> = (0..1024)
            .map(|index| {
                image_for::<ListDetail>(
                    format!("record/image/{index}"),
                    ChatImageSender::Assistant,
                    None,
                    None,
                    0,
                )
            })
            .collect();
        identify(&mut rows, &serde_json::json!({"uuid":"x".repeat(1024 * 1024)}), "record");
        assert!(rows.iter().all(|row| row.logical_id.is_none()));
    }

    #[test]
    fn record_identity_and_item_suffix_have_unambiguous_boundaries() {
        let image = read(
            r#"{"type":"assistant","uuid":"x","message":{"content":[{"type":"image","source":{}}]}}"#,
            "one",
        );
        let prompt =
            read(r#"{"type":"user","uuid":"x/image","message":{"content":"A separate prompt"}}"#, "two");
        assert_ne!(image[0].logical_id, prompt[0].logical_id);
    }

    #[test]
    fn source_strings_in_tool_results_remain_text_while_archives_keep_only_lengths() {
        let stdout = r#"[{"type":"diff","path":"/qa/not-written","oldText":"old","newText":"new"}]"#;
        let raw = serde_json::json!({"type":"user","sessionId":"s","message":{"content":[{
            "type":"tool_result", "tool_use_id":"bash", "content":stdout, "is_error":false
        }]}})
        .to_string();
        let original = read(&raw, "result");
        let row = &original[0];
        assert_eq!(row.entry.has_file_diff, Some(false));
        assert_eq!(row.entry.detail_format, Some(catch_domain::ChatDetailFormat::Text));
        assert_eq!(row.detail.as_deref(), Some(stdout));
        let archived = read_archived(&crate::archive_record(&raw), "result");
        assert_eq!(archived[0].entry.unavailable_bytes as usize, stdout.len());
        assert!(archived[0].detail.is_none());
        assert_ne!(archived[0].entry.has_file_diff, Some(true));
    }

    #[test]
    fn diagnostic_copies_of_tool_calls_do_not_reopen_them() {
        let edit = serde_json::json!({"type":"tool_use","id":"toolu_edit","name":"Edit","input":{
            "file_path":"/qa/replay-note.txt","old_string":"a","new_string":"b"
        }});
        for kind in ["api-request", "api-request-blob", "api-request-shape"] {
            let raw = serde_json::json!({"type":kind,"sessionId":"s","message":{
                "role":"assistant","content":[edit.clone()]
            }})
            .to_string();
            assert!(read(&raw, "diagnostic").is_empty(), "{kind}");
            assert!(read_archived(&crate::archive_record(&raw), "diagnostic").is_empty(), "{kind}");
        }
        let call = serde_json::json!({"type":"assistant","sessionId":"s","message":{"content":[edit]}});
        let rows = read(&call.to_string(), "call");
        assert_eq!(
            (rows[0].entry.id.as_str(), rows[0].entry.status.as_str()),
            ("tool/toolu_edit", "pending")
        );
    }

    #[test]
    fn branch_contents_only_appear_in_a_verified_child_transcript() {
        let line = r#"{"type":"assistant","sessionId":"root","agentId":"worker-1","isSidechain":true,"message":{"content":[{"type":"text","text":"Child answer"}]}}"#;
        assert!(read(line, "row").is_empty());
        let archived = crate::archive_record(line);
        let origin = branch_origin(&archived).unwrap();
        assert_eq!((origin.id.as_str(), origin.session_id.as_str()), ("worker-1", "root"));
        assert_eq!(read_branch(&archived, "row", true)[0].entry.text, "Child answer");
        let main = line.replace("\"isSidechain\":true", "\"isSidechain\":false");
        assert!(branch_origin(&main).is_none());
        assert!(read_branch(&main, "row", false).is_empty());
    }

    #[test]
    fn natural_message_end_is_final_but_truncated_and_error_text_is_unconfirmed() {
        for (stop, error, expected) in [
            ("end_turn", false, Some(ChatReplyStage::Final)),
            ("tool_use", false, Some(ChatReplyStage::Interim)),
            ("max_tokens", false, None),
            ("stop_sequence", false, None),
            ("end_turn", true, None),
        ] {
            let line = serde_json::json!({"type":"assistant","isApiErrorMessage":error,"message":{
                "stop_reason":stop,"content":[{"type":"text","text":"The response"}]
            }})
            .to_string();
            for record in [&line, &crate::archive_record(&line)] {
                let rows = read(record, "one");
                assert_eq!(rows[0].entry.text, "The response");
                assert_eq!(rows[0].entry.reply_stage, expected);
            }
        }
    }

    #[test]
    fn output_is_visible_from_source_but_only_its_length_survives_the_archive() {
        let raw = r#"{"type":"user","sessionId":"s","message":{"content":[{"type":"tool_result","tool_use_id":"t","content":"hello output","is_error":true}]}}"#;
        let original = read(raw, "one");
        assert_eq!(original.len(), 1);
        assert_eq!(original[0].entry.status, "failed");
        assert_eq!(original[0].detail.as_deref(), Some("hello output"));
        let archived = read_archived(&crate::archive_record(raw), "one");
        assert_eq!(archived[0].entry.unavailable_bytes, 12);
        assert!(archived[0].detail.is_none());
        assert!(archived.iter().all(|r| r.entry.kind != ChatKind::User));
    }

    #[test]
    fn a_user_image_stays_attached_to_its_textless_message_even_in_the_archive() {
        let raw = r#"{"type":"user","sessionId":"s","message":{"content":[{"type":"image","source":{"type":"base64","media_type":"image/png","data":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQilwCAAHAASCTVdflAAAAAElFTkSuQmCC"}}]}}"#;
        let original = read(raw, "one");
        assert_eq!(original[0].entry.kind, ChatKind::User);
        assert!(original[0].entry.text.is_empty());
        let metadata = original[1].entry.image.as_ref().unwrap();
        assert_eq!(metadata.sender, ChatImageSender::User);
        assert_eq!(metadata.message_id.as_deref(), Some("one/0"));
        assert!(original[1].detail.is_some());
        let archived = read_archived(&crate::archive_record(raw), "one");
        assert_eq!(archived[1].entry.kind, ChatKind::Image);
        assert_ne!(archived[1].entry.unavailable_bytes, 0);
        assert!(archived[1].detail.is_none());

        let injected = raw.replace("\"type\":\"user\"", "\"type\":\"user\",\"isMeta\":true");
        assert!(read(&injected, "two").is_empty());
    }
}
