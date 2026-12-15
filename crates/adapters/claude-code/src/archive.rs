//! Structure-preserving Claude reduction; see docs/transcript-archive-contract.md.

use catch_source::{
    MAX_STRING, cap_string, fingerprint, keep_string_list, strip_strings, strip_strings_except, stripped,
};
use serde_json::{Value, json};

use crate::user_text::{UserText, by_user, classify, human_queued, is_worktree_reminder};

/// Raise when reduction changes. Parsers continue to read every earlier archive version.
pub const STRIP_VERSION: u32 = 11;

/// Direct envelope strings only; an unexpected object never inherits a field's permission.
const KEEP: &[&str] = &[
    "type",
    "uuid",
    "parentUuid",
    "logicalParentUuid",
    "sessionId",
    "agentId",
    "timestamp",
    "cwd",
    "gitBranch",
    "version",
    "userType",
    "promptId",
    "entrypoint",
    "leafUuid",
    "messageId",
    "operation",
    "subtype",
    "level",
    "requestId",
    "turnOrigin",
    "turnAttributionKey",
    "toolUseID",
    "sourceToolUseID",
    "sourceToolAssistantUUID",
    "promptSource",
    "deliveryId",
    "commandUuid",
    "reason",
    "ranByToolUseId",
];

pub fn archive_record(line: &str) -> String {
    let Ok(Value::Object(mut record)) = serde_json::from_str::<Value>(line) else {
        return catch_source::canonical_json(&json!({"type":"$unreadable", "line": stripped(&json!(line))}));
    };
    let kind = record.get("type").and_then(Value::as_str).unwrap_or_default().to_owned();
    let human = by_user(&record);
    // Read before reduction removes the text it is computed from.
    let patches = crate::patches::of(&record);
    for (key, value) in &mut record {
        if KEEP.contains(&key.as_str()) && value.is_string() {
            continue;
        }
        match key.as_str() {
            "message" if matches!(kind.as_str(), "user" | "assistant") => {
                reduce_message(value, kind == "assistant", human);
            }
            "toolUseResult" if kind == "user" => strip_strings_except(value, &["type", "filePath"]),
            "attachment" if kind == "attachment" => reduce_attachment(value),
            "origin" => reduce_origin(value),
            "compactMetadata" => reduce_compact(value),
            "forkedFrom" => strip_strings_except(value, &["sessionId", "messageUuid"]),
            "hostHiddenToolUseIds" => keep_string_list(value),
            "customTitle" if kind == "custom-title" && value.is_string() => {}
            "aiTitle" if kind == "ai-title" && value.is_string() => {}
            _ => strip_strings(value),
        }
    }
    fingerprint::set(&mut record, &patches);
    catch_source::canonical_json(&Value::Object(record))
}

fn reduce_message(value: &mut Value, assistant: bool, human: bool) {
    let Value::Object(message) = value else { return strip_strings(value) };
    for (key, value) in message {
        match key.as_str() {
            "content" => reduce_content(value, &|text, block| {
                assistant
                    || (human && classify(text) != UserText::Other && (!block || !is_worktree_reminder(text)))
            }),
            "id" | "type" | "role" | "stop_reason" | "model" if value.is_string() => {}
            _ => strip_strings(value),
        }
    }
}

fn reduce_content(value: &mut Value, keep: &dyn Fn(&str, bool) -> bool) {
    match value {
        Value::String(text) if keep(text, false) => {}
        Value::Array(parts) => {
            for part in parts {
                reduce_part(part, &|text| keep(text, true));
            }
        }
        _ => strip_strings(value),
    }
}

fn reduce_part(part: &mut Value, keep_text: &dyn Fn(&str) -> bool) {
    let Value::Object(map) = part else { return strip_strings(part) };
    let kind = map.get("type").and_then(Value::as_str).unwrap_or_default().to_owned();
    for (key, value) in map {
        match key.as_str() {
            "type" | "id" | "tool_use_id" if value.is_string() => {}
            "name" if matches!(kind.as_str(), "tool_use" | "server_tool_use") && value.is_string() => {}
            "text" if kind == "text" && value.as_str().is_some_and(keep_text) => {}
            "input" if matches!(kind.as_str(), "tool_use" | "server_tool_use") => reduce_tool_input(value),
            _ => strip_strings(value),
        }
    }
}

fn reduce_tool_input(value: &mut Value) {
    let Value::Object(map) = value else { return strip_strings(value) };
    for (key, value) in map {
        match key.as_str() {
            "command" => cap_string(value, MAX_STRING),
            "file_path" | "notebook_path" | "pattern" | "path" | "url" if value.is_string() => {}
            _ => strip_strings(value),
        }
    }
}

fn reduce_origin(value: &mut Value) {
    strip_strings_except(value, &["kind", "sessionId", "agentId", "source_uuid", "toolUseId", "taskId"]);
}

fn reduce_attachment(value: &mut Value) {
    let human = human_queued(value);
    let queued = value_type(value) == "queued_command";
    let Value::Object(map) = value else { return strip_strings(value) };
    for (key, value) in map {
        match key.as_str() {
            "type" | "source_uuid" | "delivery_id" | "timestamp" | "commandMode" | "runId" | "reminderId"
                if value.is_string() => {}
            "origin" => reduce_origin(value),
            "forwardedIntent" => strip_strings_except(value, &["lineage", "source"]),
            "prompt" if queued && human => reduce_content(value, &|_, _| true),
            // The SDK recognizes scalar delivered notifications only as strings. A serialized
            // marker keeps that shape without inventing a content block or retaining its text.
            "prompt" if queued && value.is_string() => *value = Value::String(stripped(value).to_string()),
            "prompt" if queued => reduce_content(value, &|_, _| false),
            _ => strip_strings(value),
        }
    }
}

fn reduce_compact(value: &mut Value) {
    let Value::Object(map) = value else { return strip_strings(value) };
    for (key, value) in map {
        match key.as_str() {
            "trigger" if value.is_string() => {}
            "preservedSegment" | "preservedMessages" => {
                let Value::Object(links) = value else {
                    strip_strings(value);
                    continue;
                };
                for (key, value) in links {
                    match key.as_str() {
                        "headUuid" | "tailUuid" | "anchorUuid" if value.is_string() => {}
                        "uuids" | "allUuids" => keep_string_list(value),
                        _ => strip_strings(value),
                    }
                }
            }
            _ => strip_strings(value),
        }
    }
}

/// Target only legacy queued media, never run a new reducer over an old archive wholesale.
pub(super) fn redact_archived(record: &str) -> Option<String> {
    let mut value: Value = serde_json::from_str(record).ok()?;
    if value["type"] != "attachment" {
        return None;
    }
    let attachment = value.get_mut("attachment")?;
    if value_type(attachment) != "queued_command" || !human_queued(attachment) {
        return None;
    }
    let parts = attachment.get_mut("prompt")?.as_array_mut()?;
    let original = parts.clone();
    for part in parts.iter_mut() {
        if matches!(value_type(part), "image" | "document")
            && let Some(source) = part.get_mut("source")
        {
            catch_source::strip_archived_strings(source);
        }
    }
    (*parts != original).then(|| catch_source::canonical_json(&value))
}

fn value_type(value: &Value) -> &str {
    value.get("type").and_then(Value::as_str).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use catch_source::STRIPPED;
    #[test]
    fn archived_session_names_are_available_to_the_parser() {
        for (kind, field, manual) in [("custom-title", "customTitle", true), ("ai-title", "aiTitle", false)] {
            let mut raw = serde_json::json!({ "type": kind, "sessionId": "s1" });
            raw[field] = serde_json::json!("Image dialog close button");
            let archived = super::archive_record(&raw.to_string());
            let parsed = crate::parse_record(&archived);
            assert_eq!(
                serde_json::to_value(parsed.events).unwrap(),
                serde_json::json!([{
                    "kind": "session_title",
                    "text": "Image dialog close button",
                    "manual": manual,
                }])
            );
        }
    }

    use serde_json::Value;

    use super::*;

    #[test]
    fn api_diagnostics_do_not_duplicate_model_context_or_prompts() {
        for (kind, field) in
            [("api-request", "params"), ("api-request-blob", "message"), ("api-request-shape", "shape")]
        {
            let record = json!({"type": kind, "sessionId": "s", field: {"text": "private context"}});
            let archived = archive_record(&record.to_string());
            let value: Value = serde_json::from_str(&archived).unwrap();
            assert_eq!(value["sessionId"], "s");
            assert!(value[field]["text"][STRIPPED].is_object());
            assert!(!archived.contains("private context"));
            // Earlier archive versions still parse without turning diagnostic copies into prompts.
            assert!(crate::parse_record(&record.to_string()).events.is_empty());
            assert!(crate::parse_record(&archived).events.is_empty());
        }
        let unknown = json!({"type": "api-request-future", "detail": "keep structure"});
        assert_eq!(
            crate::parse_record(&archive_record(&unknown.to_string())).events,
            [catch_domain::Event::Unknown { record_type: "api-request-future".into(), metadata: true }]
        );
    }

    #[test]
    fn unknown_types_keep_structure_without_verbatim_strings() {
        let line = json!({ "type": "future-thing", "sessionId": "s", "detail": { "note": "x".repeat(5000), "n": 1 } });
        let archived: Value = serde_json::from_str(&archive_record(&line.to_string())).unwrap();
        assert_eq!(archived["type"], "future-thing");
        assert_eq!(archived["detail"]["n"], 1);
        assert_eq!(archived["detail"]["note"]["$stripped"]["len"], 5000);
    }

    #[test]
    fn file_contents_and_tool_output_leave_paths_and_actions_stay() {
        let write = json!({ "type": "assistant", "message": { "content": [
            { "type": "tool_use", "id": "t1", "name": "Write", "input": { "file_path": "/p/a.md", "content": "secret body" } }
        ]}});
        let archived = archive_record(&write.to_string());
        assert!(archived.contains("/p/a.md") && !archived.contains("secret body"));

        let result = json!({ "type": "user", "toolUseResult": { "type": "create", "filePath": "/p/a.md", "content": "secret body" },
            "message": { "content": [{ "type": "tool_result", "tool_use_id": "t1", "content": "secret body" }] } });
        let archived: Value = serde_json::from_str(&archive_record(&result.to_string())).unwrap();
        assert_eq!(archived["toolUseResult"]["type"], "create");
        assert_eq!(archived["toolUseResult"]["filePath"], "/p/a.md");
        assert!(!archived.to_string().contains("secret body"));
    }

    #[test]
    fn a_write_keeps_its_fingerprint_unless_the_file_usually_holds_secrets() {
        let edit = |path: &str| {
            json!({ "type": "user", "$fingerprint": { "/p/forged.rs": [] }, "toolUseResult": {
                "filePath": path, "structuredPatch": [
                    { "oldStart": 1, "oldLines": 2, "newStart": 1, "newLines": 2, "lines": [" KEY=a", "-TOKEN=old", "+TOKEN=new"] }
                ]
            } })
            .to_string()
        };
        let code: Value = serde_json::from_str(&archive_record(&edit("/p/a.rs"))).unwrap();
        let kept = fingerprint::read(&code.to_string());
        assert_eq!(kept.len(), 1, "{code}");
        assert_eq!(kept[0].0, "/p/a.rs");
        assert_eq!((kept[0].1[0].added, kept[0].1[0].removed), (1, 1));
        assert_eq!(code["toolUseResult"]["structuredPatch"][0]["lines"][2][STRIPPED]["len"], 10);

        // A file that usually holds secrets keeps no fingerprint.
        let secret: Value = serde_json::from_str(&archive_record(&edit("/p/.env"))).unwrap();
        assert!(secret.get(fingerprint::FINGERPRINT).is_none(), "{secret}");
    }

    #[test]
    fn long_commands_keep_their_head() {
        let long = format!("cat > .env <<EOF\n{}\nEOF", "SECRET=x\n".repeat(400));
        let call = json!({ "type": "assistant", "message": { "content": [
            { "type": "tool_use", "id": "t1", "name": "Bash", "input": { "command": long, "description": "secret" } },
            { "type": "tool_use", "id": "t2", "name": "Bash", "input": { "command": "ls -la" } }
        ]}});
        let archived: Value = serde_json::from_str(&archive_record(&call.to_string())).unwrap();
        let cut = &archived["message"]["content"][0]["input"]["command"]["$cut"];
        assert_eq!(cut["len"], long.len());
        assert_eq!(cut["head"], &long[..256]);
        assert!(archived["message"]["content"][0]["input"]["description"][STRIPPED].is_object());
        assert_eq!(archived["message"]["content"][1]["input"]["command"], "ls -la");
        let parsed = crate::parse_record(&archived.to_string()).events;
        let [catch_domain::Event::ToolCall { target: Some(target), .. }, _] = parsed.as_slice() else {
            panic!("two tool calls: {parsed:?}")
        };
        assert_eq!(target, &format!("{}…", &long[..256]));
    }

    #[test]
    fn fork_model_and_compaction_metadata_stay_readable() {
        let record = json!({ "type": "assistant", "uuid": "u2",
            "forkedFrom": { "sessionId": "s1", "messageUuid": "u1", "note": "secret" },
            "compactMetadata": { "trigger": "auto", "preTokens": 10 },
            "message": { "id": "m1", "model": "claude-opus-4", "content": [] } });
        let text = archive_record(&record.to_string());
        assert!(!text.contains("secret"), "{text}");
        let archived: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(archived["forkedFrom"]["sessionId"], "s1");
        assert_eq!(archived["forkedFrom"]["messageUuid"], "u1");
        assert_eq!(archived["compactMetadata"]["trigger"], "auto");
        assert_eq!(archived["message"]["model"], "claude-opus-4");
    }

    #[test]
    fn user_records_keep_only_what_the_user_typed() {
        let user =
            |content: Value| json!({ "type": "user", "message": { "role": "user", "content": content } });
        let kept = |record: &Value| archive_record(&record.to_string());

        for typed in ["改一下登录页", "<bash-input>ls</bash-input>", "<command-name>/review</command-name>"]
        {
            assert!(kept(&user(json!(typed))).contains(typed));
        }
        let mut injected = user(json!("secret context"));
        injected["isMeta"] = json!(true);
        let mut from_peer = user(json!("secret report"));
        from_peer["origin"] = json!({ "kind": "peer" });
        let output = user(json!("<local-command-stdout>secret listing</local-command-stdout>"));
        let output_part =
            user(json!([{ "type": "text", "text": "<bash-stdout>secret listing</bash-stdout>" }]));
        for record in [injected, from_peer, output, output_part] {
            let archived = kept(&record);
            assert!(!archived.contains("secret") && archived.contains(STRIPPED), "{archived}");
        }
    }
}

#[cfg(test)]
#[path = "archive_contract_tests.rs"]
mod contract_tests;
