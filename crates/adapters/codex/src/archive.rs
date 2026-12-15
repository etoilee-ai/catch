//! Structure-preserving Codex reduction; see docs/transcript-archive-contract.md.

use catch_source::{
    MAX_STRING, cap_string, fingerprint, keep_string_list, strip_strings, strip_strings_except, stripped,
};
use serde_json::{Map, Value, json};

use crate::patch;

/// Raise when reduction changes. Parsers continue to read every earlier archive version.
pub const STRIP_VERSION: u32 = 5;

pub fn archive_record(line: &str) -> String {
    let Ok(Value::Object(mut record)) = serde_json::from_str::<Value>(line) else {
        return catch_source::canonical_json(&json!({"type":"$unreadable", "line":stripped(&json!(line))}));
    };
    let kind = item_type(&record);
    // Read before reduction removes the text it is computed from.
    let patches = crate::patches::of(&record);
    for (key, value) in &mut record {
        match key.as_str() {
            "type" | "timestamp" if value.is_string() => {}
            "payload" => reduce_payload(value, &kind),
            _ => strip_strings(value),
        }
    }
    fingerprint::set(&mut record, &patches);
    catch_source::canonical_json(&Value::Object(record))
}

fn reduce_payload(value: &mut Value, kind: &str) {
    match kind {
        "session_meta" | "turn_context" => reduce_session(value),
        "response_item" => reduce_item(value, false),
        "event_msg" => reduce_event(value),
        "compacted" => reduce_compacted(value),
        _ => strip_strings(value),
    }
}

fn reduce_session(value: &mut Value) {
    let Value::Object(map) = value else { return strip_strings(value) };
    for (key, value) in map {
        match key.as_str() {
            "id" | "session_id" | "parent_thread_id" | "turn_id" | "cwd" | "timestamp" | "cli_version"
            | "thread_source" | "agent_nickname" | "forked_from_id" | "history_mode" | "model"
                if value.is_string() => {}
            "source" => reduce_source(value),
            "history_base" => strip_strings_except(value, &["thread_id"]),
            "git" => strip_strings_except(value, &["branch", "commit_hash", "repository_url"]),
            _ => strip_strings(value),
        }
    }
}

/// Each replaced item keeps who said it, not what was said: the bodies are copies of the
/// conversation before compaction, already archived by their own records.
fn reduce_compacted(value: &mut Value) {
    let Value::Object(map) = value else { return strip_strings(value) };
    for (key, value) in map {
        match (key.as_str(), value) {
            ("replacement_history", Value::Array(items)) => {
                for item in items {
                    strip_strings_except(item, &["type", "role", "id", "call_id"]);
                }
            }
            (_, value) => strip_strings(value),
        }
    }
}

fn reduce_source(value: &mut Value) {
    match value {
        Value::String(_) => {}
        Value::Object(map) => {
            for (key, value) in map {
                match key.as_str() {
                    "subagent" => {
                        let Value::Object(subagent) = value else {
                            strip_strings(value);
                            continue;
                        };
                        for (key, value) in subagent {
                            if key == "thread_spawn" {
                                strip_strings_except(value, &["parent_thread_id", "agent_nickname"]);
                            } else {
                                strip_strings(value);
                            }
                        }
                    }
                    _ => strip_strings(value),
                }
            }
        }
        _ => strip_strings(value),
    }
}

fn reduce_item(value: &mut Value, thread: bool) {
    let Value::Object(map) = value else { return strip_strings(value) };
    let kind = item_type(map);
    let name = map.get("name").and_then(Value::as_str).unwrap_or_default().to_owned();
    let verbatim = if thread {
        kind == "UserMessage"
    } else {
        kind == "message" && map.get("role").and_then(Value::as_str) == Some("assistant")
    };
    for (key, value) in map {
        match key.as_str() {
            "type" | "id" | "client_id" | "call_id" | "turn_id" | "role" | "name" | "status" | "phase"
            | "server" | "tool"
                if value.is_string() => {}
            "content" if matches!(kind.as_str(), "message" | "UserMessage" | "AgentMessage") => {
                reduce_content(value, verbatim);
            }
            "arguments" if kind == "function_call" => reduce_arguments(value),
            "input" if kind == "custom_tool_call" && name == "apply_patch" => patch_string(value),
            "action" if kind == "local_shell_call" => reduce_command(value),
            "cmd" | "command" if kind == "CommandExecution" => command_value(value),
            "cwd" if kind == "CommandExecution" && value.is_string() => {}
            "changes" if kind == "FileChange" => reduce_changes(value),
            _ => strip_strings(value),
        }
    }
}

fn reduce_event(value: &mut Value) {
    let Value::Object(map) = value else { return strip_strings(value) };
    let kind = item_type(map);
    for (key, value) in map {
        match key.as_str() {
            "type" | "id" | "client_id" | "call_id" | "turn_id" | "status" | "reason"
                if value.is_string() => {}
            "message" if kind == "user_message" && value.is_string() => {}
            "local_images" if kind == "user_message" => keep_string_list(value),
            "item" if matches!(kind.as_str(), "item_started" | "item_completed") => reduce_item(value, true),
            "cmd" | "command" if matches!(kind.as_str(), "exec_command_begin" | "exec_command_end") => {
                command_value(value);
            }
            "cwd"
                if matches!(kind.as_str(), "exec_command_begin" | "exec_command_end")
                    && value.is_string() => {}
            "changes" if matches!(kind.as_str(), "patch_apply_begin" | "patch_apply_end") => {
                reduce_changes(value);
            }
            "invocation" if kind == "mcp_tool_call_end" => strip_strings_except(value, &["server", "tool"]),
            _ => strip_strings(value),
        }
    }
}

fn reduce_content(value: &mut Value, verbatim: bool) {
    match value {
        Value::String(_) if verbatim => {}
        Value::Array(parts) => {
            for part in parts {
                let local_image = part["type"] == "local_image";
                let text =
                    matches!(part["type"].as_str(), Some("text" | "Text" | "input_text" | "output_text"));
                let fields: &[&str] = if verbatim && local_image {
                    &["type", "path"]
                } else if verbatim && text {
                    &["type", "text"]
                } else {
                    &["type"]
                };
                strip_strings_except(part, fields);
            }
        }
        _ => strip_strings(value),
    }
}

/// Keep encoded arguments valid JSON; unknown nested fields still use the default strip rule.
fn reduce_arguments(value: &mut Value) {
    let decoded = value.as_str().and_then(|text| serde_json::from_str::<Value>(text).ok());
    if let Some(mut decoded @ (Value::Object(_) | Value::Array(_))) = decoded {
        reduce_command(&mut decoded);
        *value = Value::String(catch_source::canonical_json(&decoded));
    } else {
        strip_strings(value);
    }
}

fn reduce_command(value: &mut Value) {
    let Value::Object(map) = value else { return strip_strings(value) };
    for (key, value) in map {
        match key.as_str() {
            "cmd" | "command" => command_value(value),
            "workdir" | "cwd" | "path" | "file_path" | "type" if value.is_string() => {}
            _ => strip_strings(value),
        }
    }
}

fn command_value(value: &mut Value) {
    match value {
        Value::String(text) if text.contains("*** Begin Patch") => *text = patch::headers(text),
        Value::String(_) => cap_string(value, MAX_STRING),
        Value::Array(parts) => parts.iter_mut().for_each(command_value),
        _ => strip_strings(value),
    }
}

fn patch_string(value: &mut Value) {
    if let Value::String(text) = value {
        if text.contains("*** Begin Patch") {
            *text = patch::headers(text);
        }
    } else {
        strip_strings(value);
    }
}

fn reduce_changes(value: &mut Value) {
    if let Value::Object(changes) = value {
        for change in changes.values_mut() {
            strip_strings_except(change, &["type", "move_path"]);
        }
    } else {
        strip_strings(value);
    }
}

fn item_type(map: &Map<String, Value>) -> String {
    map.get("type").and_then(Value::as_str).unwrap_or_default().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn archived(line: &Value) -> Value {
        serde_json::from_str(&archive_record(&line.to_string())).unwrap()
    }

    #[test]
    fn the_users_words_and_the_agents_replies_stay_whole() {
        let long = "改一下登录页。".repeat(400);
        let prompt = json!({ "type": "event_msg", "payload": { "type": "user_message", "message": long } });
        assert_eq!(archived(&prompt)["payload"]["message"], long.as_str());
        let reply = json!({ "type": "response_item", "payload": { "type": "message", "role": "assistant",
            "content": [{ "type": "output_text", "text": long }] } });
        assert_eq!(archived(&reply)["payload"]["content"][0]["text"], long.as_str());
        let item = json!({ "type": "event_msg", "payload": { "type": "item_completed",
            "item": { "type": "UserMessage", "content": [{ "type": "text", "text": "跑一下测试" }] } } });
        assert_eq!(archived(&item)["payload"]["item"]["content"][0]["text"], "跑一下测试");
    }

    #[test]
    fn injected_context_reasoning_output_and_file_contents_leave() {
        let records = [
            json!({ "type": "session_meta", "payload": { "id": "t1", "cwd": "/w",
                "base_instructions": { "text": "secret harness" } } }),
            json!({ "type": "response_item", "payload": { "type": "message", "role": "user",
                "content": [{ "type": "input_text", "text": "<environment_context>secret</environment_context>" }] } }),
            json!({ "type": "response_item", "payload": { "type": "reasoning", "encrypted_content": "secret" } }),
            json!({ "type": "response_item", "payload": { "type": "custom_tool_call", "name": "exec",
                "input": "tools.apply_patch(\"*** Begin Patch\\n*** Add File: /w/a\\n+secret\")" } }),
            json!({ "type": "event_msg", "payload": { "type": "exec_command_end", "command": ["ls"],
                "aggregated_output": "secret listing" } }),
            json!({ "type": "event_msg", "payload": { "type": "agent_message", "message": "secret copy" } }),
            json!({ "type": "event_msg", "payload": { "type": "mcp_tool_call_end",
                "invocation": { "server": "docs", "tool": "read" }, "result": { "Ok": { "content": [{ "text": "secret page" }] } } } }),
            json!({ "type": "event_msg", "payload": { "type": "item_completed", "item": { "type": "McpToolCall",
                "server": "docs", "tool": "read", "result": { "content": [{ "text": "secret page" }] } } } }),
            json!({ "type": "response_item", "payload": { "type": "compaction", "encrypted_content": "secret" } }),
        ];
        for record in records {
            let text = archive_record(&record.to_string());
            assert!(!text.contains("secret") && text.contains("$stripped"), "{text}");
            for input in [&record.to_string(), &text] {
                assert!(
                    crate::parse_record(input)
                        .events
                        .iter()
                        .all(|event| !matches!(event, catch_domain::Event::Unknown { .. })),
                    "supported reduction input must not be reported as format drift: {input}"
                );
            }
        }
        assert_eq!(
            archived(&json!({ "type": "session_meta", "payload": { "id": "t1", "cwd": "/w" } }))["payload"]["cwd"],
            "/w"
        );
    }

    #[test]
    fn patches_keep_which_files_they_touched_and_how() {
        let call = json!({ "type": "response_item", "payload": { "type": "custom_tool_call", "name": "apply_patch",
            "input": "*** Begin Patch\n*** Update File: /w/a.rs\n-secret\n+secret\n*** End Patch\n" } });
        assert_eq!(
            archived(&call)["payload"]["input"],
            "*** Begin Patch\n*** Update File: /w/a.rs\n*** End Patch"
        );
        let end = json!({ "type": "event_msg", "payload": { "type": "patch_apply_end", "success": true,
            "changes": { "/w/a.md": { "type": "add", "content": "secret" },
                         "/w/b.rs": { "type": "update", "unified_diff": "secret", "move_path": "/w/c.rs" } } } });
        let kept = archived(&end);
        assert_eq!(kept["payload"]["changes"]["/w/a.md"]["type"], "add");
        assert_eq!(kept["payload"]["changes"]["/w/b.rs"]["move_path"], "/w/c.rs");
        assert!(!catch_source::canonical_json(&kept).contains("secret"));
    }

    #[test]
    fn long_arguments_stay_readable_json() {
        let arguments = json!({ "cmd": "x".repeat(3000), "workdir": "/w" }).to_string();
        let call = json!({ "type": "response_item", "payload": { "type": "function_call", "name": "exec_command",
            "arguments": arguments } });
        let kept = archived(&call);
        let arguments: Value = serde_json::from_str(kept["payload"]["arguments"].as_str().unwrap()).unwrap();
        assert_eq!(arguments["workdir"], "/w");
        assert_eq!(arguments["cmd"]["$cut"]["len"], 3000);
        assert_eq!(arguments["cmd"]["$cut"]["head"], "x".repeat(256));
        let event = json!({ "type": "event_msg", "payload": { "type": "exec_command_begin",
            "command": ["bash", "-lc", "y".repeat(3000)] } });
        let kept = archived(&event);
        assert_eq!(kept["payload"]["command"][1], "-lc");
        assert_eq!(kept["payload"]["command"][2]["$cut"]["len"], 3000);
    }

    #[test]
    fn fork_history_and_model_metadata_stay_readable() {
        let meta = json!({ "type": "session_meta", "payload": { "id": "t2", "forked_from_id": "t1",
            "history_mode": "paginated", "history_base": { "thread_id": "t0", "note": "secret" } } });
        let kept = archived(&meta);
        assert_eq!(kept["payload"]["forked_from_id"], "t1");
        assert_eq!(kept["payload"]["history_mode"], "paginated");
        assert_eq!(kept["payload"]["history_base"]["thread_id"], "t0");
        assert!(!archive_record(&meta.to_string()).contains("secret"));
        let turn = json!({ "type": "turn_context", "payload": { "turn_id": "u1", "model": "gpt-5" } });
        assert_eq!(archived(&turn)["payload"]["model"], "gpt-5");
    }

    #[test]
    fn replacement_history_keeps_roles_without_bodies() {
        let compacted = json!({ "type": "compacted", "payload": { "message": "secret summary",
            "replacement_history": [
                { "type": "message", "role": "user", "content": [{ "type": "input_text", "text": "secret ask" }] },
                { "type": "function_call", "call_id": "c1", "name": "shell", "arguments": "secret" },
            ] } });
        let text = archive_record(&compacted.to_string());
        assert!(!text.contains("secret"), "{text}");
        let kept: Value = serde_json::from_str(&text).unwrap();
        let history = &kept["payload"]["replacement_history"];
        assert_eq!(history[0]["role"], "user");
        assert_eq!(history[0]["type"], "message");
        assert_eq!(history[1]["call_id"], "c1");
    }

    #[test]
    fn many_arguments_keep_their_structure() {
        let command: Vec<String> = (0..1000).map(|n| format!("file-{n:04}")).collect();
        let call = json!({ "type": "response_item", "payload": { "type": "function_call", "name": "shell",
            "arguments": json!({ "command": command, "workdir": "/w" }).to_string() } });
        let kept = archived(&call);
        let encoded = kept["payload"]["arguments"].as_str().unwrap();
        let arguments: Value = serde_json::from_str(encoded).unwrap();
        assert_eq!(arguments["command"].as_array().unwrap().len(), 1000);
        assert_eq!(arguments["command"][0], "file-0000");
        assert_eq!(arguments["workdir"], "/w");
    }

    #[test]
    fn unknown_types_keep_structure_without_verbatim_strings() {
        let line = json!({ "type": "future_thing", "payload": { "note": "x".repeat(5000), "n": 1 } });
        let kept = archived(&line);
        assert_eq!(kept["payload"]["n"], 1);
        assert_eq!(kept["payload"]["note"]["$stripped"]["len"], 5000);
    }
}

#[cfg(test)]
#[path = "archive_contract_tests.rs"]
mod contract_tests;
