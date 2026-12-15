//! Turns an archived Claude Code record into events. Which text in a user record is the user's
//! own is decided in `user_text`.

use catch_domain::{ChatReplyStage, Event, ParsedRecord, WriteAction};
use serde_json::{Map, Value};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use crate::format::SILENT_TYPES;
use crate::user_text::{UserText, by_user, classify, content_text, human_queued};

pub fn parse_record(record: &str) -> ParsedRecord {
    let Ok(Value::Object(r)) = serde_json::from_str::<Value>(record) else {
        return unknown("$unreadable");
    };
    let mut parsed = ParsedRecord {
        session_id: text(&r, "sessionId"),
        at: text(&r, "timestamp").as_deref().and_then(millis),
        cwd: text(&r, "cwd"),
        git_branch: text(&r, "gitBranch"),
        agent_version: text(&r, "version"),
        ..Default::default()
    };
    let events = &mut parsed.events;
    match r.get("type").and_then(Value::as_str).unwrap_or_default() {
        "user" => user(&r, events),
        "assistant" => {
            assistant(&r, events);
            if r.get("isApiErrorMessage") != Some(&Value::Bool(true))
                && events.iter().any(|event| matches!(event, Event::Reply { .. }))
            {
                parsed.reply_stage =
                    match r.get("message").and_then(|m| m.get("stop_reason")).and_then(Value::as_str) {
                        Some("end_turn") => Some(ChatReplyStage::Final),
                        Some("tool_use" | "pause_turn") => Some(ChatReplyStage::Interim),
                        _ => None,
                    };
            }
        }
        "attachment" => attachment(&r, events),
        "custom-title" => session_title(&r, "customTitle", true, events),
        "ai-title" => session_title(&r, "aiTitle", false, events),
        t if SILENT_TYPES.contains(&t) => {}
        other => crate::format::unknown_type(&r, other, events),
    }
    crate::format::inspect(&r, events);
    parsed.input = crate::provenance::for_record(&r, events);
    catch_source::relay::extract(&mut parsed);
    parsed
}

fn session_title(record: &Map<String, Value>, field: &str, manual: bool, events: &mut Vec<Event>) {
    if record.get("isSidechain").and_then(Value::as_bool) != Some(true)
        && let Some(text) = text(record, field).filter(|title| !title.trim().is_empty())
    {
        events.push(Event::SessionTitle { text, manual });
    }
}

fn unknown(record_type: &str) -> ParsedRecord {
    ParsedRecord {
        events: vec![Event::Unknown { record_type: record_type.to_owned(), metadata: false }],
        ..Default::default()
    }
}

fn text(map: &Map<String, Value>, key: &str) -> Option<String> {
    map.get(key).and_then(Value::as_str).map(str::to_owned)
}

fn millis(timestamp: &str) -> Option<i64> {
    let at = OffsetDateTime::parse(timestamp, &Rfc3339).ok()?;
    i64::try_from(at.unix_timestamp_nanos() / 1_000_000).ok()
}

fn user(r: &Map<String, Value>, events: &mut Vec<Event>) {
    if by_user(r)
        && let Some(content) = r.get("message").and_then(|m| m.get("content"))
    {
        user_content(content, true, events);
    }
    if let Some(Value::Object(result)) = r.get("toolUseResult") {
        let action = match result.get("type").and_then(Value::as_str) {
            Some("create") => Some(WriteAction::Created),
            // Edit and MultiEdit report the path without a type.
            Some("update") | None => Some(WriteAction::Modified),
            Some(_) => None,
        };
        if let (Some(action), Some(path)) = (action, text(result, "filePath")) {
            events.push(Event::FileWritten { path, action });
        }
        if result.get("interrupted").and_then(Value::as_bool) == Some(true) {
            events.push(Event::Interrupted);
        }
    }
}

fn user_content(content: &Value, injected_reminders: bool, events: &mut Vec<Event>) {
    let text = content_text(content, injected_reminders);
    if text.as_deref().is_none_or(|text| text.trim().is_empty())
        && content.as_array().is_some_and(|parts| parts.iter().any(|part| part["type"] == "image"))
    {
        events.push(Event::ImagePrompt);
    } else if let Some(text) = text {
        user_text(&text, events);
    }
}

fn user_text(content: &str, events: &mut Vec<Event>) {
    match classify(content) {
        UserText::Interrupted => events.push(Event::Interrupted),
        UserText::Typed(text) => events.push(Event::Prompt { text }),
        UserText::LocalCommand | UserText::Other => {}
    }
}

fn assistant(r: &Map<String, Value>, events: &mut Vec<Event>) {
    let Some(Value::Array(parts)) = r.get("message").and_then(|m| m.get("content")) else {
        return;
    };
    let mut reply = Vec::new();
    for part in parts {
        match part.get("type").and_then(Value::as_str) {
            Some("text") => {
                if let Some(text) = part.get("text").and_then(Value::as_str).filter(|t| !t.trim().is_empty())
                {
                    reply.push(text);
                }
            }
            Some("tool_use") => events.push(tool_call(part)),
            _ => {}
        }
    }
    if !reply.is_empty() {
        events.insert(0, Event::Reply { text: reply.join("\n") });
    }
}

fn tool_call(part: &Value) -> Event {
    let name = part.get("name").and_then(Value::as_str).unwrap_or_default().to_owned();
    let input = part.get("input");
    let field = |key: &str| input.and_then(|i| i.get(key)).and_then(Value::as_str).map(str::to_owned);
    let target = ["file_path", "notebook_path", "command", "pattern", "path", "url"]
        .iter()
        .find_map(|key| input.and_then(|i| i.get(*key)).and_then(catch_source::text_or_cut_head));
    let writes = match name.as_str() {
        "Write" | "Edit" | "MultiEdit" => field("file_path"),
        "NotebookEdit" => field("notebook_path"),
        _ => None,
    };
    Event::ToolCall { name, target, writes }
}

/// A prompt the user typed while the agent was busy arrives as a `queued_command` attachment.
fn attachment(r: &Map<String, Value>, events: &mut Vec<Event>) {
    let Some(attachment) = r.get("attachment") else { return };
    if human_queued(attachment)
        && let Some(prompt) = attachment.get("prompt")
    {
        user_content(prompt, false, events);
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::archive_record;

    fn events(record: &Value) -> Vec<Event> {
        parse_record(&archive_record(&record.to_string())).events
    }

    fn prompt(text: &str) -> Event {
        Event::Prompt { text: text.to_owned() }
    }

    #[test]
    fn only_the_users_own_words_are_prompts() {
        let user =
            |content: Value| json!({ "type": "user", "message": { "role": "user", "content": content } });
        assert_eq!(events(&user(json!("改一下登录页"))), [prompt("改一下登录页")]);
        assert_eq!(
            events(&user(json!(
                "<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>12</command-args>"
            ))),
            [prompt("/review 12")]
        );
        assert!(events(&user(json!("<local-command-stdout>done</local-command-stdout>"))).is_empty());
        assert_eq!(events(&user(json!("[Request interrupted by user]"))), [Event::Interrupted]);
        assert!(
            events(&user(json!([{ "type": "tool_result", "tool_use_id": "t", "content": "out" }])))
                .is_empty()
        );

        let mut injected = user(json!("context"));
        injected["isMeta"] = json!(true);
        assert!(events(&injected).is_empty());
        let mut from_peer = user(json!("report"));
        from_peer["origin"] = json!({ "kind": "peer" });
        assert!(events(&from_peer).is_empty());
    }

    #[test]
    fn worktree_reminders_do_not_replace_the_users_words_or_image_prompt() {
        let reminder = "<system-reminder>\nYou are operating in a git worktree.\nWorktree path: /projects/demo\n</system-reminder>\n\n";
        let question = "这种查看图片的弹窗，关闭按钮符合设计指引吗？";
        let record = json!({"type":"user","message":{"content":[
            {"type":"image","source":{"type":"base64","data":"image"}},
            {"type":"text","text":reminder},
            {"type":"text","text":question}
        ]}});
        // Earlier archives retained the reminder, so both paths must classify it identically.
        assert_eq!(parse_record(&record.to_string()).events, [prompt(question)]);
        assert_eq!(events(&record), [prompt(question)]);
        assert!(!archive_record(&record.to_string()).contains("You are operating"));
        let mut image_only = record.clone();
        image_only["message"]["content"].as_array_mut().unwrap().pop();
        assert_eq!(parse_record(&image_only.to_string()).events, [Event::ImagePrompt]);
        assert_eq!(events(&image_only), [Event::ImagePrompt]);
        assert_eq!(events(&json!({"type":"user","message":{"content":reminder}})), [prompt(reminder)]);
        let quoted = format!("解释这个标签：\n{reminder}");
        assert_eq!(events(&json!({"type":"user","message":{"content":quoted}})), [prompt(&quoted)]);
    }

    #[test]
    fn human_reminder_tags_remain_prompts_and_survive_archiving() {
        let text = "<system-reminder>Please explain this instruction</system-reminder>";
        for content in [json!(text), json!([{"type":"text","text":text}])] {
            let record = json!({"type":"user","message":{"content":content}});
            assert_eq!(parse_record(&record.to_string()).events, [prompt(text)]);
            assert_eq!(events(&record), [prompt(text)]);
            assert!(archive_record(&record.to_string()).contains(text));
        }
        for text in [
            text,
            "<system-reminder>\nYou are operating in a git worktree.\nWorktree path: /project/demo\n</system-reminder>",
        ] {
            let record = json!({"type":"attachment","attachment":{
                "type":"queued_command","origin":{"kind":"human"},"prompt":text
            }});
            assert_eq!(parse_record(&record.to_string()).events, [prompt(text)]);
            assert_eq!(events(&record), [prompt(text)]);
        }
    }

    #[test]
    fn queued_commands_count_only_when_the_user_typed_them() {
        let queued = |kind: &str| {
            json!({ "type": "attachment", "attachment": {
                "type": "queued_command", "prompt": "顺便把测试也跑一下", "commandMode": "prompt", "origin": { "kind": kind }
            }})
        };
        assert_eq!(events(&queued("human")), [prompt("顺便把测试也跑一下")]);
        let from_task = queued("task-notification");
        assert!(events(&from_task).is_empty());
        assert!(archive_record(&from_task.to_string()).contains("$stripped"));
        assert!(!archive_record(&from_task.to_string()).contains("顺便"));
    }
}
