//! Nested event vocabulary is audited even when a record contributes no indexed facts.

use catch_domain::Event;
use serde_json::{Map, Value};

pub(super) const SILENT_ITEMS: &[&str] = &[
    "reasoning",
    "agent_message",
    "function_call_output",
    "custom_tool_call_output",
    "additional_tools",
    "tool_search_call",
    "tool_search_output",
    "web_search_call",
    "image_generation_call",
    "compaction",
    "configuration_update",
    "compaction_trigger",
    "context_compaction",
];

pub(super) const EVENTS: &[&str] = &[
    "user_message",
    "agent_message",
    "agent_reasoning",
    "agent_reasoning_raw_content",
    "exec_command_begin",
    "exec_command_end",
    "item_started",
    "item_completed",
    "task_complete",
    "task_started",
    "thread_settings_applied",
    "token_count",
    "raw_response_completed",
    "turn_aborted",
    "patch_apply_begin",
    "patch_apply_end",
    "mcp_tool_call_end",
    "turn_diff",
];
pub(super) const ITEMS: &[&str] = &[
    "UserMessage",
    "AgentMessage",
    "CommandExecution",
    "FileChange",
    "McpToolCall",
    "Reasoning",
    "ImageView",
    "Extension",
    "SubAgentActivity",
    "ContextCompaction",
    "CollabAgentToolCall",
    "FunctionCallOutput",
];

/// Codex records have no message chain that could place one outside the conversation, so every
/// unknown record stays in the potentially conversational diagnostic group (ADR-0014).
pub(super) fn unknown(record_type: String) -> Event {
    Event::Unknown { record_type, metadata: false }
}

pub(super) fn inspect(record: &Map<String, Value>, events: &mut Vec<Event>) {
    if events.iter().any(|event| matches!(event, Event::Unknown { .. })) {
        return;
    }
    if record.get("type").and_then(Value::as_str) != Some("event_msg") {
        return;
    }
    let payload = record.get("payload").unwrap_or(&Value::Null);
    let kind = payload["type"].as_str().unwrap_or("<missing>");
    if !EVENTS.contains(&kind) {
        events.push(unknown(format!("event_msg:{kind}")));
    } else if matches!(kind, "item_started" | "item_completed") {
        let item = payload["item"]["type"].as_str().unwrap_or("<missing>");
        if !ITEMS.contains(&item) {
            events.push(unknown(format!("event_msg:{kind}:{item}")));
        }
    }
}
