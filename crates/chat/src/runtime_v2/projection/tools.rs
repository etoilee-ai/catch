use super::Projection;
use crate::{
    ChatError,
    state::{RetainedDetail, State},
};
use agent_client_protocol::v2::schema::ToolCallUpdate;
use catch_domain::ChatDetailFormat;
use serde_json::{Value, json};

pub(super) struct Tool {
    pub(super) wire: ToolCallUpdate,
    charge: usize,
    pub(super) rendered: usize,
    pub(super) terminal_id: Option<String>,
    pub(super) rendered_terminal: Option<String>,
    pub(super) terminal_revision: Option<u64>,
}

impl Projection {
    pub(super) fn tool(&mut self, s: &mut State, u: &Value) -> Result<(), ChatError> {
        let update: ToolCallUpdate = serde_json::from_value(u.clone())?;
        let id = update.tool_call_id.to_string();
        let mut wire =
            self.tools.get(&id).map_or_else(|| ToolCallUpdate::new(id.clone()), |t| t.wire.clone());
        wire.apply_update(update);
        let value = serde_json::to_value(&wire)?;
        let terminal_id = value["content"]
            .as_array()
            .and_then(|parts| {
                parts.iter().find(|c| c["type"] == "terminal").and_then(|c| c["terminalId"].as_str())
            })
            .map(str::to_owned);
        let charge = serde_json::to_vec(&wire)?.len()
            + id.len()
            + 256
            + terminal_id.as_ref().map_or(0, |id| id.len() * 2);
        let previous = self.tools.get(&id).map_or(0, |t| t.charge);
        s.reserve(charge.saturating_sub(previous))?;
        s.bytes = s.bytes.saturating_sub(previous.saturating_sub(charge));
        let rendered = self.tools.get(&id).map_or(0, |t| t.rendered);
        let rendered_terminal = self.tools.get(&id).and_then(|t| t.rendered_terminal.clone());
        let terminal_revision = self.tools.get(&id).and_then(|t| t.terminal_revision);
        self.tools.insert(
            id.clone(),
            Tool { wire, charge, rendered, terminal_id, rendered_terminal, terminal_revision },
        );
        self.render(s, &id)
    }

    pub(super) fn tool_chunk(&mut self, s: &mut State, u: &Value) -> Result<(), ChatError> {
        let Some(id) = u["toolCallId"].as_str() else {
            return Ok(());
        };
        let Some(tool) = self.tools.get(id) else {
            return Ok(());
        };
        let mut snapshot = serde_json::to_value(&tool.wire)?;
        let mut content = snapshot["content"].as_array().cloned().unwrap_or_default();
        content.push(u["content"].clone());
        snapshot["content"] = json!(content);
        self.tool(s, &snapshot)
    }

    fn render(&mut self, s: &mut State, id: &str) -> Result<(), ChatError> {
        let tool = self.tools.get(id).expect("cached tool");
        let key = format!("tool-{id}");
        let mut snapshot = serde_json::to_value(&tool.wire)?;
        snapshot["sessionUpdate"] = json!("tool_call_update");
        let terminal = tool.terminal_id.as_ref().and_then(|id| self.terminals.get(id));
        // Build a complete replacement off-state. A refused allocation leaves the shown tool intact.
        let mut fresh = State::new(s.summary());
        fresh.next_detail_revision = s.next_detail_revision;
        fresh.tool(&snapshot)?;
        let mut item = fresh.view.entries.pop().expect("tool projection creates one row");
        if let Some(terminal) = terminal {
            let text = terminal.prefix();
            let facts = terminal.facts.clone();
            let preview = catch_source::history::text_tail(text.chars());
            item.text = preview.text;
            item.preview_truncated = Some(preview.truncated);
            item.detail_format = Some(ChatDetailFormat::Text);
            item.has_file_diff = Some(false);
            item.terminal = Some(facts.clone());
            item.detail_bytes = terminal.raw_len(text.len()).min(u32::MAX as usize) as u32;
            fresh.details.insert(
                key.clone(),
                RetainedDetail {
                    text,
                    revision: None,
                    format: Some(ChatDetailFormat::Text),
                    terminal: Some(facts),
                },
            );
        }
        let mut detail = fresh.details.remove(&key);
        let same = tool.terminal_revision == terminal.map(|t| t.revision)
            && tool.rendered_terminal.as_ref() == terminal.and(tool.terminal_id.as_ref())
            && detail
                .as_ref()
                .zip(s.details.get(&key))
                .is_some_and(|(n, o)| n.text == o.text && n.format == o.format && n.terminal == o.terminal);
        if let Some(d) = &mut detail {
            if same {
                d.revision = s.details.get(&key).and_then(|d| d.revision.clone());
            } else {
                s.next_detail_revision += 1;
                d.revision = Some(format!("detail-{}", s.next_detail_revision));
            }
            item.detail_revision = d.revision.clone();
        } else {
            item.detail_revision = None;
            item.detail_bytes = 0;
        }
        let charge = item.memory_bytes()
            + detail.as_ref().map_or(0, |d| {
                d.text.len() + d.terminal.as_ref().map_or(0, catch_domain::ChatTerminal::string_bytes)
            });
        s.reserve(charge.saturating_sub(tool.rendered))?;
        s.bytes = s.bytes.saturating_sub(tool.rendered.saturating_sub(charge));
        if let Some(index) = s.view.entries.iter().position(|e| e.id == key) {
            s.view.entries[index] = item;
            s.changes.record(index, None);
        } else {
            s.mark_interim_reply();
            s.view.entries.push(item);
            s.changes.record(s.view.entries.len() - 1, None);
        }
        s.details.remove(&key);
        if let Some(d) = detail {
            s.details.insert(key, d);
        }
        let revision = terminal.map(|t| t.revision);
        let terminal_id = terminal.and(tool.terminal_id.clone());
        let tool = self.tools.get_mut(id).expect("cached tool");
        tool.rendered = charge;
        tool.rendered_terminal = terminal_id;
        tool.terminal_revision = revision;
        Ok(())
    }
}
