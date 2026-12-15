//! V2 patches are reduced before the existing typed presentation sees them.
use crate::{
    ChatError,
    state::{RetainedDetail, State, entry},
};
use catch_domain::{ChatImageSender, ChatKind, ChatPhase};
use serde_json::Value;
use std::collections::HashMap;

mod terminal;
mod tools;

#[derive(Default)]
pub(crate) struct Projection {
    tools: HashMap<String, tools::Tool>,
    terminals: HashMap<String, terminal::Terminal>,
}

impl State {
    pub(super) fn update_v2(&mut self, update: &Value) -> Result<(), ChatError> {
        if crate::inactive(&self.view.phase) {
            return Ok(());
        }
        let mut projection = std::mem::take(&mut self.v2);
        let result = projection.update(self, update);
        self.v2 = projection;
        result
    }

    pub(super) fn bind_prompt_id(&mut self, native: &str) -> Result<(), ChatError> {
        let prefix = format!("prompt-{}", self.view.turn);
        let indexes: Vec<_> = self
            .view
            .entries
            .iter()
            .enumerate()
            .filter(|(_, e)| e.id == prefix || e.id == format!("{prefix}-said"))
            .map(|(i, _)| i)
            .collect();
        let extra = indexes
            .iter()
            .map(|i| {
                native.len().saturating_sub(self.view.entries[*i].message_id.as_ref().map_or(0, String::len))
            })
            .sum();
        self.reserve(extra)?;
        for index in indexes {
            self.view.entries[index].message_id = Some(native.into());
            self.changes.record(index, None);
        }
        Ok(())
    }
}

impl Projection {
    fn update(&mut self, s: &mut State, u: &Value) -> Result<(), ChatError> {
        match u["sessionUpdate"].as_str().unwrap_or_default() {
            "tool_call_update" => self.tool(s, u),
            "terminal_update" | "terminal_output_chunk" => self.terminal(s, u),
            "tool_call_content_chunk" => self.tool_chunk(s, u),
            "agent_message" | "agent_thought" | "user_message" => message(s, u),
            "agent_message_chunk" | "agent_thought_chunk" | "user_message_chunk" => chunk(s, u),
            "plan_update" => plan(s, u),
            "plan_removed" => {
                let key = format!("v2-plan-{}", u["planId"].as_str().unwrap_or_default());
                if let Some(index) = s.view.entries.iter().position(|e| e.id == key) {
                    let latest = s.changes.latest_index();
                    let entry = s.view.entries.remove(index);
                    s.bytes = s.bytes.saturating_sub(entry.memory_bytes());
                    s.changes.invalidate();
                    if let Some(latest) = latest.filter(|latest| *latest != index) {
                        s.changes.record(latest - usize::from(latest > index), None);
                    }
                }
                Ok(())
            }
            _ => s.update(u),
        }
    }
}

#[cfg(test)]
mod tests;

fn role(u: &Value) -> ChatKind {
    match u["sessionUpdate"].as_str() {
        Some("user_message" | "user_message_chunk") => ChatKind::User,
        Some("agent_thought" | "agent_thought_chunk") => ChatKind::Thought,
        _ => ChatKind::Assistant,
    }
}

fn owned(e: &catch_domain::ChatEntry, id: &str, kind: &ChatKind) -> bool {
    e.message_id.as_deref() == Some(id)
        && (e.kind == *kind
            || e.image.as_ref().is_some_and(|i| {
                (*kind == ChatKind::User && i.sender == ChatImageSender::User)
                    || (*kind == ChatKind::Assistant && i.sender == ChatImageSender::Assistant)
            }))
}

fn chunk(s: &mut State, u: &Value) -> Result<(), ChatError> {
    let kind = role(u);
    if kind == ChatKind::User && s.view.phase != ChatPhase::Connecting {
        return Ok(());
    }
    let Some(id) = u["messageId"].as_str() else {
        return Ok(());
    };
    if let Some(text) = u["content"]["text"].as_str().filter(|_| u["content"]["type"] == "text")
        && let Some(index) = s
            .view
            .entries
            .iter()
            .enumerate()
            .rev()
            .find(|(_, e)| e.kind == kind && e.message_id.as_deref() == Some(id))
            .map(|(i, _)| i)
    {
        if index < s.live_start {
            return Ok(());
        }
        s.reserve(text.len())?;
        let from = s.view.entries[index].text.len();
        s.view.entries[index].text.push_str(text);
        s.changes.record(index, Some(from));
        return Ok(());
    }
    s.update(u)
}

fn message(s: &mut State, u: &Value) -> Result<(), ChatError> {
    let kind = role(u);
    if kind == ChatKind::User && s.view.phase != ChatPhase::Connecting {
        return Ok(());
    }
    let Some(id) = u["messageId"].as_str() else {
        return Ok(());
    };
    let Some(content) = u.get("content").filter(|v| !v.is_null()) else {
        return Ok(());
    };
    let Some(parts) = content.as_array() else {
        return Ok(());
    };
    if s.view.entries.iter().take(s.live_start).any(|e| owned(e, id, &kind)) {
        return Ok(());
    }
    let mut entries = Vec::new();
    let mut details = Vec::new();
    for (part, block) in parts.iter().enumerate() {
        let key = format!("v2-{id}-{part}");
        if block["type"] == "text" {
            if let Some(text) = block["text"].as_str() {
                let mut e = entry(key, kind.clone(), text.into());
                e.message_id = Some(id.into());
                entries.push(e);
            }
        } else if block["type"] == "image" && kind != ChatKind::Thought {
            let sender =
                if kind == ChatKind::User { ChatImageSender::User } else { ChatImageSender::Assistant };
            let mut image = catch_source::history::image(
                key.clone(),
                sender,
                entries.first().map(|e: &catch_domain::ChatEntry| e.id.clone()),
                block["mimeType"].as_str().zip(block["data"].as_str()),
                0,
            );
            image.entry.message_id = Some(id.into());
            entries.push(image.entry);
            if let Some(text) = image.detail {
                details.push((key, RetainedDetail { text, revision: None, format: None, terminal: None }));
            }
        }
    }
    let old: usize = s
        .view
        .entries
        .iter()
        .filter(|e| owned(e, id, &kind))
        .map(|e| e.memory_bytes() + s.details.get(&e.id).map_or(0, |d| d.text.len()))
        .sum();
    let new = entries.iter().map(catch_domain::ChatEntry::memory_bytes).sum::<usize>()
        + details.iter().map(|(_, d)| d.text.len()).sum::<usize>();
    s.reserve(new.saturating_sub(old))?;
    s.bytes = s.bytes.saturating_sub(old.saturating_sub(new));
    let positions: Vec<_> =
        s.view.entries.iter().enumerate().filter_map(|(i, e)| owned(e, id, &kind).then_some(i)).collect();
    let position = positions.first().copied().unwrap_or(s.view.entries.len());
    let count = entries.len();
    let shifts = !positions.is_empty()
        && (positions.len() != count
            || positions.iter().enumerate().any(|(i, &index)| index != position + i));
    s.view.entries.retain(|e| {
        if owned(e, id, &kind) {
            s.details.remove(&e.id);
            false
        } else {
            true
        }
    });
    s.view.entries.splice(position..position, entries);
    s.details.extend(details);
    if shifts {
        s.changes.invalidate();
    }
    for index in position..position + count {
        s.changes.record(index, None);
    }
    Ok(())
}

fn plan(s: &mut State, u: &Value) -> Result<(), ChatError> {
    let p = &u["plan"];
    let Some(id) = p["planId"].as_str() else {
        return Ok(());
    };
    let text = if p["type"] == "items" {
        p["entries"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|e| {
                format!(
                    "[{}] {}",
                    e["status"].as_str().unwrap_or_default(),
                    e["content"].as_str().unwrap_or_default()
                )
            })
            .collect::<Vec<_>>()
            .join("\n")
    } else if let Some(text) = p["content"].as_str() {
        text.into()
    } else {
        serde_json::to_string(p)?
    };
    let key = format!("v2-plan-{id}");
    if let Some(index) = s.view.entries.iter().position(|e| e.id == key) {
        let old = s.view.entries[index].text.len();
        s.reserve(text.len().saturating_sub(old))?;
        s.bytes = s.bytes.saturating_sub(old.saturating_sub(text.len()));
        s.view.entries[index].text = text;
        s.changes.record(index, None);
    } else {
        s.reserve(text.len() + 256 + key.len())?;
        s.view.entries.push(entry(key, ChatKind::Plan, text));
        s.changes.record(s.view.entries.len() - 1, None);
    }
    Ok(())
}
