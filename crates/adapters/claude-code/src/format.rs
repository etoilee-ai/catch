//! Reviewed transcript vocabulary, shared by production diagnostics and the offline verifier.

use catch_domain::Event;
use serde_json::{Map, Value};

pub(super) const SILENT_TYPES: &[&str] = &[
    "system",
    "summary",
    "queue-operation",
    "last-prompt",
    "ai-title",
    "file-history-snapshot",
    "file-history-delta",
    "pr-link",
    "tools-used",
    "atis-latch",
    "api-request",
    "api-request-route",
    "api-request-blob",
    "api-request-shape",
    "cost-state",
    "mode",
    "session-owner",
    "agent-name",
    "custom-title",
    "permission-mode",
    "call-started",
];

pub(super) const ATTACHMENTS: &[&str] = &[
    "credential_org",
    "date",
    "environment",
    "model",
    "prompt_snapshot",
    "queued_command",
    "remote_session_change",
    "session_context",
    "skill_listing",
    "hook_success",
    "hook_system_message",
    "hook_additional_context",
    "deferred_tools_delta",
    "mcp_instructions_delta",
    "agent_listing_delta",
    "async_hook_response",
    "instructions",
    "hook_non_blocking_error",
    "auto_mode",
    "deferred_tools_record",
    "silent_turn_reminder",
    "command_permissions",
    "invoked_skills",
    "thinking_drop",
    "nested_memory",
    "edited_text_file",
    "file",
    "compact_file_reference",
    "total_tokens_reminder",
    "budget_usd",
];

/// Fields that put a record in the conversation: on the message chain, or carrying a turn.
const CONVERSATION_FIELDS: &[&str] = &["uuid", "parentUuid", "message"];

const USER_BLOCKS: &[&str] = &["text", "image", "document", "tool_result"];
const ASSISTANT_BLOCKS: &[&str] = &["text", "thinking", "redacted_thinking", "tool_use", "server_tool_use"];

/// A top-level type outside the vocabulary. Catch reads every turn, prompt, reply and file write
/// from records on the message chain, so one without any conversation field is unreviewed
/// metadata (ADR-0014). Archive reduction keeps these fields, so the original and the archived
/// record decide the same. Catch's `$unreadable` marker and a record without a type show nothing
/// of their structure.
pub(super) fn unknown_type(record: &Map<String, Value>, record_type: &str, events: &mut Vec<Event>) {
    let metadata = !record_type.is_empty()
        && !record_type.starts_with('$')
        && !CONVERSATION_FIELDS.iter().any(|field| record.contains_key(*field));
    events.push(Event::Unknown { record_type: record_type.to_owned(), metadata });
}

pub(super) fn inspect(record: &Map<String, Value>, events: &mut Vec<Event>) {
    match record.get("type").and_then(Value::as_str) {
        Some("attachment") => {
            let attachment = record.get("attachment").unwrap_or(&Value::Null);
            let kind = attachment["type"].as_str().unwrap_or("<missing>");
            if !ATTACHMENTS.contains(&kind) {
                unknown(events, format!("attachment:{kind}"), unknown_attachment_is_metadata(attachment));
            } else if crate::user_text::human_queued(attachment) {
                blocks(&attachment["prompt"], "attachment:queued_command.prompt", USER_BLOCKS, events);
            }
        }
        Some("user") => {
            if let Some(content) = record.get("message").and_then(|m| m.get("content")) {
                blocks(content, "user.content", USER_BLOCKS, events);
            }
        }
        Some("assistant") => {
            if let Some(content) = record.get("message").and_then(|m| m.get("content")) {
                blocks(content, "assistant.content", ASSISTANT_BLOCKS, events);
            }
        }
        _ => {}
    }
}

/// Catch reads only one thing from an attachment: input with an explicit human origin, as
/// `queued_command` carries it. An absent origin does not establish a human author, and
/// `renderedRole` does not either: injected context is rendered as `user` and queued input as
/// `system`. An unknown kind without that origin is therefore unreviewed metadata (ADR-0014).
/// Archive reduction keeps the attachment's type and `origin.kind`, so the original and the
/// archived record decide the same. An attachment without a type shows nothing of what it is.
fn unknown_attachment_is_metadata(attachment: &Value) -> bool {
    attachment["type"].is_string() && attachment["origin"]["kind"] != "human"
}

fn blocks(content: &Value, path: &str, known: &[&str], events: &mut Vec<Event>) {
    if content.is_string() || content.get(catch_source::STRIPPED).is_some() {
        return;
    }
    let Some(parts) = content.as_array() else {
        unknown(events, format!("{path}:<invalid-shape>"), false);
        return;
    };
    for part in parts {
        let kind = part["type"].as_str().unwrap_or("<missing>");
        if !known.contains(&kind) {
            unknown(events, format!("{path}:{kind}"), false);
        } else if kind == "text"
            && !part["text"].is_string()
            && part["text"].get(catch_source::STRIPPED).is_none()
        {
            unknown(events, format!("{path}:text:<invalid-shape>"), false);
        }
    }
}

fn unknown(events: &mut Vec<Event>, record_type: String, metadata: bool) {
    // Health counts records, so one line contributes at most one diagnostic.
    if !events.iter().any(|event| matches!(event, Event::Unknown { .. })) {
        events.push(Event::Unknown { record_type, metadata });
    }
}
