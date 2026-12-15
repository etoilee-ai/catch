//! Tools retain their machine-readable action independently of free-form display titles.
use catch_domain::{ChatKind, ChatTerminal, ChatTool};
use serde_json::Value;

use super::{
    ChatError,
    state::{MEMORY_LIMIT, State, entry},
    tool_detail::ToolDetail,
};

struct ToolUpdate {
    index: Option<usize>,
    tool: ChatTool,
    paths: Option<Vec<String>>,
    removed: usize,
    added: usize,
}

impl State {
    pub(super) fn tool(&mut self, update: &Value) -> Result<(), ChatError> {
        let id = format!("tool-{}", update["toolCallId"].as_str().unwrap_or_default());
        let mut detail = ToolDetail::prepare(self, &id, update)?;
        let metadata =
            self.prepare_tool_update(&id, update, detail.preview.as_ref(), detail.terminal(self, &id));
        let bytes = self
            .bytes
            .saturating_sub(detail.removed + metadata.removed)
            .saturating_add(detail.added + metadata.added);
        if bytes > MEMORY_LIMIT {
            return Err(ChatError::Issue(catch_domain::ChatIssue::MemoryLimit));
        }
        // Full detail and its published identity enter the transcript through one admission.
        self.bytes = bytes;
        let revision = detail.commit(self, &id);
        let index = match metadata.index {
            Some(index) => index,
            None => {
                if update["sessionUpdate"] == "tool_call" {
                    self.mark_interim_reply();
                }
                self.view.entries.push(entry(id.clone(), ChatKind::Tool, String::new()));
                self.view.entries.len() - 1
            }
        };
        let item = &mut self.view.entries[index];
        item.tool = Some(metadata.tool);
        if let Some(title) = update["title"].as_str() {
            item.title = title.into();
        }
        if let Some(status) = update["status"].as_str() {
            item.status = status.into();
        }
        if let Some(paths) = metadata.paths {
            item.paths = paths;
        }
        if let Some(full) = self.details.get(&id) {
            item.detail_bytes = full.text.len().min(u32::MAX as usize) as u32;
            item.terminal.clone_from(&full.terminal);
        }
        if let Some(preview) = detail.preview {
            item.text = preview.text;
            item.preview_truncated = Some(preview.truncated);
        }
        if let Some(revision) = revision {
            item.detail_revision = Some(revision);
        }
        if let Some((format, has_file_diff)) = detail.interpretation {
            item.detail_format = format;
            item.has_file_diff = has_file_diff;
        }
        self.changes.record(index, None);
        Ok(())
    }

    fn prepare_tool_update(
        &self,
        id: &str,
        update: &Value,
        preview: Option<&catch_source::history::Preview>,
        terminal: Option<&ChatTerminal>,
    ) -> ToolUpdate {
        let index = self.view.entries.iter().position(|entry| entry.id == id);
        let empty = entry(String::new(), ChatKind::Tool, String::new());
        let old = index.map_or(&empty, |index| &self.view.entries[index]);
        let paths = update["locations"].as_array().map(|locations| {
            locations
                .iter()
                .filter_map(|location| location["path"].as_str().map(str::to_owned))
                .collect::<Vec<_>>()
        });
        let mut tool = catch_source::history::tool_metadata(
            update["name"]
                .as_str()
                .or_else(|| old.tool.as_ref().and_then(|tool| tool.name.as_deref()))
                .unwrap_or_default(),
            update["kind"].as_str(),
            &update["rawInput"],
            paths.as_deref().unwrap_or(&old.paths),
        );
        if let Some(previous) = &old.tool {
            if update["kind"].is_null() && tool.name == previous.name {
                tool.kind = previous.kind;
            }
            tool.command = tool.command.or_else(|| previous.command.clone());
            tool.target = tool.target.or_else(|| previous.target.clone());
        }
        let removed = old.tool.as_ref().map_or(0, catch_domain::ChatTool::string_bytes)
            + old.terminal.as_ref().map_or(0, catch_domain::ChatTerminal::string_bytes)
            + update["title"].as_str().map_or(0, |_| old.title.len())
            + paths.as_ref().map_or(0, |_| old.paths.iter().map(String::len).sum::<usize>())
            + preview.map_or(0, |_| old.text.len());
        let added = tool.string_bytes()
            + terminal.map_or(0, catch_domain::ChatTerminal::string_bytes)
            + update["title"].as_str().map_or(0, str::len)
            + paths.as_ref().map_or(0, |paths| paths.iter().map(String::len).sum::<usize>())
            + preview.map_or(0, |preview| preview.text.len())
            + if index.is_none() { 256 } else { 0 };
        ToolUpdate { index, tool, paths, removed, added }
    }
}
