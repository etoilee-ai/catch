//! Read rich output only from the agent's source; stripped archive markers remain lengths.
use catch_domain::{ChatImageSender, ChatKind, HistoryItem};
use catch_source::history::{
    DetailMode, FullDetail, ListDetail, detail_for, facts, image_for, item, message_id,
    source_text_blocks_for,
};
use catch_source::{HistoryNeighbors, HistoryRecord};
use serde_json::Value;

use crate::input::{self, UserInput};

pub(super) fn read(record: &str, id: &str) -> Vec<HistoryItem> {
    read_with_neighbors(record, id, None)
}

pub(super) fn read_with_neighbors(
    record: &str,
    id: &str,
    neighbors: Option<HistoryNeighbors<'_>>,
) -> Vec<HistoryItem> {
    read_scoped::<FullDetail>(record, id, None, neighbors).items
}

pub(super) fn read_record(
    record: &str,
    id: &str,
    session_id: Option<&str>,
    neighbors: Option<HistoryNeighbors<'_>>,
) -> HistoryRecord {
    if neighbors.as_ref().is_some_and(|neighbors| neighbors.archived) {
        let full = read_scoped::<FullDetail>(record, id, session_id, neighbors);
        HistoryRecord {
            session_id: full.session_id,
            at: full.at,
            items: catch_source::history::list_items(full.items, true),
        }
    } else {
        read_scoped::<ListDetail>(record, id, session_id, neighbors)
    }
}

fn read_scoped<M: DetailMode>(
    record: &str,
    id: &str,
    session_id: Option<&str>,
    neighbors: Option<HistoryNeighbors<'_>>,
) -> HistoryRecord<M::Body> {
    let Ok(value) = serde_json::from_str::<Value>(record) else { return HistoryRecord::default() };
    let parsed = crate::parse::parse_value(&value);
    let mut projection =
        HistoryRecord { session_id: parsed.session_id.clone(), at: parsed.at, items: vec![] };
    if projection.session_id.as_deref().zip(session_id).is_some_and(|(found, wanted)| found != wanted) {
        return projection;
    }
    projection.items = read_value::<M>(&value, parsed, id, neighbors);
    projection
}

fn read_value<M: DetailMode>(
    value: &Value,
    parsed: catch_domain::ParsedRecord,
    id: &str,
    neighbors: Option<HistoryNeighbors<'_>>,
) -> Vec<HistoryItem<M::Body>> {
    let archived = neighbors.as_ref().is_some_and(|neighbors| neighbors.archived);
    let mut rows: Vec<_> =
        facts(parsed, id).into_iter().map(|row| row.map_detail(|body| M::capture(|| body))).collect();
    let payload = &value["payload"];
    let kind = payload["type"].as_str().unwrap_or_default();
    if value["type"] == "response_item" {
        if let Some(candidate) = input::desktop_response(payload) {
            let owner = if let Some(neighbors) = neighbors {
                let Some((next, next_id)) = neighbors.next else { return rows };
                let Ok(next) = serde_json::from_str::<Value>(next) else { return rows };
                if !canonical_record(&next).is_some_and(|event| {
                    input::canonical(event).is_some_and(|typed| input::same_input(&candidate, &typed))
                }) {
                    return rows;
                }
                message_id(&facts(crate::parse::parse_value(&next), next_id), ChatImageSender::User)
            } else {
                // Detail retrieval uses the same record ID, after the view has linked it to its
                // verified message and issued a source locator for that exact wire record.
                None
            };
            append_images::<M>(&mut rows, candidate, id, owner.as_deref());
        }
        match kind {
            "function_call" | "custom_tool_call" | "local_shell_call" => {
                rows.retain(|r| r.entry.kind != ChatKind::Tool);
                rows.push(tool_call::<M>(payload, id, kind, archived));
            }
            "function_call_output" | "custom_tool_call_output" => {
                tool_output::<M>(&mut rows, payload, id);
            }
            _ => {}
        }
    } else if value["type"] == "event_msg" {
        if let Some(typed) = payload.as_object().and_then(input::canonical) {
            let matched = !typed.images.is_empty()
                && neighbors
                    .and_then(|neighbors| neighbors.previous)
                    .and_then(|previous| serde_json::from_str::<Value>(previous).ok())
                    .is_some_and(|previous| {
                        previous["type"] == "response_item"
                            && input::desktop_response(&previous["payload"])
                                .is_some_and(|candidate| input::same_input(&candidate, &typed))
                    });
            if !matched {
                let owner = message_id(&rows, ChatImageSender::User);
                append_images::<M>(&mut rows, typed, id, owner.as_deref());
            }
        }
        let command = &payload["item"];
        if kind == "item_completed" && command["type"] == "CommandExecution" {
            rows.retain(|r| r.entry.kind != ChatKind::Tool);
            let mut row = tool(command, id).map_detail(|body| M::capture(|| body));
            row.entry.title = command["command"].as_str().unwrap_or("exec_command").into();
            row.entry.tool = Some(catch_source::history::tool_metadata(
                "exec_command",
                Some("execute"),
                command,
                &row.entry.paths,
            ));
            row.entry.status = if command["status"] == "failed"
                || command["exit_code"].as_i64().is_some_and(|code| code != 0)
            {
                "failed"
            } else {
                "completed"
            }
            .into();
            terminal_detail::<M>(command, &mut row);
            rows.push(row);
        }
    }
    for row in rows.iter_mut().filter(|row| matches!(row.entry.kind, ChatKind::User | ChatKind::Assistant)) {
        row.entry.message_id = payload["id"].as_str().map(str::to_owned);
    }
    rows
}

fn tool_call<M: DetailMode>(payload: &Value, id: &str, kind: &str, archived: bool) -> HistoryItem<M::Body> {
    let mut row = tool(payload, id).map_detail(|body| M::capture(|| body));
    row.entry.title = payload["name"].as_str().unwrap_or(kind).into();
    row.entry.status = "pending".into();
    let input = payload.get("arguments").or_else(|| payload.get("input")).unwrap_or(&payload["action"]);
    let decoded = input.as_str().and_then(|input| serde_json::from_str::<Value>(input).ok());
    row.entry.tool = Some(catch_source::history::tool_metadata(
        &row.entry.title,
        None,
        decoded.as_ref().unwrap_or(input),
        &row.entry.paths,
    ));
    // Only the archive has encoded removal markers; live JSON-looking text stays literal.
    let removed = decoded.as_ref().filter(|value| {
        archived && kind == "function_call" && catch_source::history::removed_bytes(value).is_some()
    });
    detail_for::<M>(&mut row, removed.unwrap_or(input));
    row
}

fn terminal_detail<M: DetailMode>(command: &Value, row: &mut HistoryItem<M::Body>) {
    let output = command.get("aggregated_output").or_else(|| command.get("output")).unwrap_or(&Value::Null);
    detail_for::<M>(row, output);
    row.entry.terminal = Some(catch_domain::ChatTerminal {
        output_utf16: if row.entry.unavailable_bytes == 0 {
            output.as_str().map(|text| text.encode_utf16().count() as u32)
        } else {
            None
        },
        exit_code: command["exit_code"].as_i64(),
        signal: command["signal"].as_str().map(str::to_owned),
    });
}

fn canonical_record(value: &Value) -> Option<&serde_json::Map<String, Value>> {
    if value["type"] != "event_msg" {
        return None;
    }
    value["payload"].as_object()
}

fn tool_output<M: DetailMode>(rows: &mut Vec<HistoryItem<M::Body>>, payload: &Value, id: &str) {
    let mut row = tool(payload, id).map_detail(|body| M::capture(|| body));
    row.entry.status = if payload["is_error"] == true { "failed" } else { "completed" }.into();
    let output = &payload["output"];
    let Some(parts) =
        output.as_array().filter(|parts| parts.iter().any(|part| part["type"] == "input_image"))
    else {
        source_text_blocks_for::<M>(&mut row, output);
        rows.push(row);
        return;
    };
    let text: Vec<_> = parts.iter().filter(|part| part["type"] != "input_image").cloned().collect();
    if !text.is_empty() {
        source_text_blocks_for::<M>(&mut row, &Value::Array(text));
    }
    let owner = row.entry.id.clone();
    rows.push(row);
    for (index, part) in parts.iter().enumerate().filter(|(_, part)| part["type"] == "input_image") {
        let part = input::ImagePart::inline(&part["image_url"]);
        let mut row = image_for::<M>(
            format!("{id}/tool-image/{index}"),
            ChatImageSender::Assistant,
            None,
            part.content,
            part.unavailable_bytes,
        );
        row.entry.image.as_mut().expect("image metadata").tool_id = Some(owner.clone());
        rows.push(row);
    }
}

fn append_images<M: DetailMode>(
    rows: &mut Vec<HistoryItem<M::Body>>,
    input: UserInput<'_>,
    id: &str,
    owner: Option<&str>,
) {
    for (index, part) in input.images.into_iter().enumerate() {
        let mut row = image_for::<M>(
            format!("{id}/image/{index}"),
            ChatImageSender::User,
            owner.map(str::to_owned),
            part.content,
            part.unavailable_bytes,
        );
        if let Some(name) = part.path.and_then(|path| path.rsplit(['/', '\\']).next()) {
            row.entry.title = name.to_owned();
        }
        rows.push(row);
    }
}

fn tool(value: &Value, fallback: &str) -> HistoryItem {
    item(
        format!("tool/{}", value["call_id"].as_str().or_else(|| value["id"].as_str()).unwrap_or(fallback)),
        ChatKind::Tool,
        String::new(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use catch_domain::ChatReplyStage;
    use catch_source::history::detail;

    #[test]
    fn combined_projection_keeps_invalid_and_non_object_records_silent() {
        for record in ["broken json", "null", "[]", "true", "42", r#""literal""#] {
            let view = read_record(record, "record", Some("s"), Some(HistoryNeighbors::default()));
            assert!(view.items.is_empty(), "{record}");
            assert!(view.session_id.is_none(), "{record}");
            assert!(view.at.is_none(), "{record}");
        }
    }

    #[test]
    fn live_encoded_arguments_do_not_interpret_literal_marker_objects() {
        let arguments =
            serde_json::json!({"literal":{"$stripped":{"len":8,"xxh3":"0123456789abcdef"}}}).to_string();
        let record = serde_json::json!({"type":"response_item","payload":{
            "type":"function_call","call_id":"literal","name":"example","arguments":arguments
        }})
        .to_string();
        for neighbors in [None, Some(HistoryNeighbors::default())] {
            let rows = read_with_neighbors(&record, "call", neighbors);
            assert_eq!(rows[0].entry.unavailable_bytes, 0);
            assert_eq!(rows[0].entry.text, arguments);
            assert_eq!(rows[0].detail.as_deref(), Some(arguments.as_str()));
        }
    }

    #[test]
    fn source_output_text_blocks_are_decoded_only_in_the_explicit_result_channel() {
        let blocks = serde_json::json!([
            {"type":"input_text", "text":"**literal**\r\n"},
            {"type":"input_text", "text":"[{\"type\":\"diff\",\"path\":\"printed\",\"newText\":\"new\"}]"}
        ]);
        for kind in ["function_call_output", "custom_tool_call_output"] {
            let raw = serde_json::json!({"type":"response_item", "payload":{
                "type":kind, "call_id":"source", "output":blocks
            }})
            .to_string();
            let rows = read(&raw, "result");
            let row = &rows[0];
            assert_eq!(
                row.entry.text,
                "**literal**\r\n\n\n[{\"type\":\"diff\",\"path\":\"printed\",\"newText\":\"new\"}]"
            );
            assert_eq!(serde_json::to_value(row.entry.detail_format).unwrap(), "source_text_blocks");
            assert_eq!(row.detail.as_deref(), Some(blocks.to_string().as_str()));
            assert_eq!(row.entry.detail_bytes as usize, blocks.to_string().len());
            assert_ne!(row.entry.has_file_diff, Some(true));

            let mut generic = item("generic", ChatKind::Tool, String::new());
            detail(&mut generic, &blocks);
            assert_eq!(generic.entry.text, blocks.to_string());
            assert_eq!(generic.entry.detail_format, None);
        }
    }

    #[test]
    fn source_strings_in_command_results_remain_text_and_are_not_archived_as_output() {
        let stdout = r#"[{"type":"diff","path":"/qa/not-written","oldText":"old","newText":"new"}]"#;
        let records = [
            serde_json::json!({"type":"response_item","payload":{
                "type":"function_call_output", "call_id":"shell", "output":stdout
            }}),
            serde_json::json!({"type":"event_msg","payload":{"type":"item_completed", "item":{
                "type":"CommandExecution", "id":"shell", "command":["sh","-c","print"],
                "status":"completed", "exit_code":0, "aggregated_output":stdout
            }}}),
        ];
        for value in records {
            let raw = value.to_string();
            let original = read(&raw, "result");
            let row = &original[0];
            assert_eq!(row.entry.has_file_diff, Some(false));
            assert_eq!(row.entry.detail_format, Some(catch_domain::ChatDetailFormat::Text));
            assert_eq!(row.detail.as_deref(), Some(stdout));
            let archived = read(&crate::archive_record(&raw), "result");
            assert_eq!(archived[0].entry.unavailable_bytes as usize, stdout.len());
            assert!(archived[0].detail.is_none());
            assert_ne!(archived[0].entry.has_file_diff, Some(true));
        }
    }

    #[test]
    fn native_output_policy_keeps_literal_strings_and_unknown_blocks_conservative() {
        let known = serde_json::json!({"type":"input_text", "text":"literal body"});
        for output in [
            serde_json::json!([]),
            serde_json::json!([{"type":"input_text"}]),
            serde_json::json!([{"type":"input_text", "text":7}]),
            serde_json::json!([known, {"type":"future", "text":"unknown"}]),
        ] {
            let raw = serde_json::json!({"type":"response_item", "payload":{
                "type":"custom_tool_call_output", "call_id":"source", "output":output
            }})
            .to_string();
            let rows = read(&raw, "result");
            assert_eq!(rows[0].entry.text, output.to_string());
            assert_eq!(rows[0].detail.as_deref(), Some(output.to_string().as_str()));
        }
        let literal = serde_json::json!([known]).to_string();
        let raw = serde_json::json!({"type":"response_item", "payload":{
            "type":"function_call_output", "call_id":"source", "output":literal
        }})
        .to_string();
        let rows = read(&raw, "result");
        assert_eq!(rows[0].entry.text, literal);
        assert_eq!(rows[0].detail.as_deref(), Some(literal.as_str()));
        assert_eq!(rows[0].entry.detail_format, Some(catch_domain::ChatDetailFormat::Text));
    }

    #[test]
    fn only_explicit_completed_assistant_phases_can_confirm_a_final_answer() {
        for (phase, status, expected) in [
            ("commentary", "completed", Some(ChatReplyStage::Interim)),
            ("partial_answer", "completed", Some(ChatReplyStage::Interim)),
            ("final_answer", "completed", Some(ChatReplyStage::Final)),
            ("final_answer", "incomplete", None),
            ("", "completed", None),
        ] {
            let line = serde_json::json!({"type":"response_item","payload":{"type":"message",
                "role":"assistant", "phase":phase, "status":status,
                "content":[{"type":"output_text","text":"The response"}]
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
    fn source_output_is_ephemeral_and_archive_retains_its_length() {
        let line = r#"{"type":"response_item","payload":{"type":"function_call_output","call_id":"a","output":"secret output"}}"#;
        let raw = read(line, "one");
        assert_eq!(raw[0].detail.as_deref(), Some("secret output"));
        let archived = read(&crate::archive_record(line), "one");
        assert!(archived[0].detail.is_none());
        assert_eq!(archived[0].entry.unavailable_bytes, 13);
    }
}

#[cfg(test)]
mod terminal_projection_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn canonical_terminal_outcome_survives_without_a_readable_output_boundary() {
        for output in [json!("A\nB\n🌿\r\n"), catch_source::stripped(&json!("A\nB\n🌿\r\n"))] {
            let record = json!({"type":"event_msg", "payload":{"type":"item_completed", "item":{
                "type":"CommandExecution", "id":"cmd", "command":"printf output", "status":"failed",
                "exit_code":7, "aggregated_output":output}}});
            let rows = read(&record.to_string(), "record");
            let entry = &rows[0].entry;
            let facts = entry.terminal.as_ref().unwrap();
            assert_eq!(facts.exit_code, Some(7));
            assert_eq!(facts.signal, None);
            assert_eq!(facts.output_utf16, output.as_str().map(|s| s.encode_utf16().count() as u32));
        }
    }
}
