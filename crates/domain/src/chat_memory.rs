use crate::{ChatEntry, ChatEntryNotice, ChatTerminal, ChatTool};

impl ChatEntry {
    /// Owned allocations, including spare capacity; inline storage belongs to the containing row.
    pub fn allocated_bytes(&self) -> usize {
        let Self {
            id,
            source_aliases,
            message_id,
            title,
            text,
            status,
            detail_revision,
            terminal,
            image,
            tool,
            paths,
            kind: _,
            detail_bytes: _,
            preview_truncated: _,
            detail_format: _,
            has_file_diff: _,
            reply_stage: _,
            notice: _,
            unavailable_bytes: _,
            at: _,
        } = self;
        id.capacity()
            + source_aliases.allocated_bytes()
            + title.capacity()
            + text.capacity()
            + status.capacity()
            + message_id.as_ref().map_or(0, String::capacity)
            + detail_revision.as_ref().map_or(0, String::capacity)
            + paths.capacity() * std::mem::size_of::<String>()
            + paths.iter().map(String::capacity).sum::<usize>()
            + image.as_ref().map_or(0, |image| {
                image.message_id.as_ref().map_or(0, String::capacity)
                    + image.tool_id.as_ref().map_or(0, String::capacity)
            })
            + tool.as_ref().map_or(0, |tool| {
                tool.name.as_ref().map_or(0, String::capacity)
                    + tool.command.as_ref().map_or(0, String::capacity)
                    + tool.target.as_ref().map_or(0, String::capacity)
            })
            + terminal.as_ref().and_then(|terminal| terminal.signal.as_ref()).map_or(0, String::capacity)
    }

    /// Shared history budget: fixed entry allowance plus retained strings and typed notices.
    pub fn memory_bytes(&self) -> usize {
        256 + self.id.len()
            + self.source_aliases.memory_bytes()
            + self.message_id.as_ref().map_or(0, String::len)
            + self.image.as_ref().map_or(0, |image| {
                image.message_id.as_ref().map_or(0, String::len)
                    + image.tool_id.as_ref().map_or(0, String::len)
            })
            + self.title.len()
            + self.text.len()
            + self.status.len()
            + self.detail_revision.as_ref().map_or(0, String::len)
            + self.paths.iter().map(String::len).sum::<usize>()
            + self.tool.as_ref().map_or(0, ChatTool::string_bytes)
            + self.terminal.as_ref().map_or(0, ChatTerminal::string_bytes)
            + self.notice.as_ref().map_or(0, |_| std::mem::size_of::<ChatEntryNotice>())
    }
}

impl ChatTool {
    /// Strings retained in addition to the containing entry's fixed allowance.
    pub fn string_bytes(&self) -> usize {
        self.name.as_ref().map_or(0, String::len)
            + self.command.as_ref().map_or(0, String::len)
            + self.target.as_ref().map_or(0, String::len)
    }
}

impl ChatTerminal {
    pub fn string_bytes(&self) -> usize {
        self.signal.as_ref().map_or(0, String::len)
    }
}
