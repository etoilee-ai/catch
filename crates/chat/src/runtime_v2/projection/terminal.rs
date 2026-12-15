//! Append terminal bytes and readable prefixes once; encode raw diagnostics only on a detail read.
use super::{Projection, tools::Tool};
use crate::{
    ChatError,
    state::{MEMORY_LIMIT, RetainedDetail, State},
};
use agent_client_protocol::{schema::MaybeUndefined, v2::schema::TerminalUpdate};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use catch_domain::{ChatDetailFormat, ChatEntry, ChatIssue, ChatTerminal};
use serde_json::{Value, json};

pub(super) struct Terminal {
    wire: TerminalUpdate,
    bytes: Vec<u8>,
    processed: usize,
    footer: String,
    charge: usize,
    pub(super) facts: ChatTerminal,
    pub(super) revision: u64,
}

impl Terminal {
    pub(super) fn prefix(&self) -> String {
        String::from_utf8_lossy(&self.bytes[..self.processed]).into_owned()
    }
    pub(super) fn raw_len(&self, prefix: usize) -> usize {
        prefix + 2 + self.footer.len() + self.bytes.len().div_ceil(3) * 4
    }
    fn raw(&self, prefix: &str) -> String {
        let mut footer: Value = serde_json::from_str(&self.footer).expect("retained terminal JSON");
        footer["output"]["data"] = json!(STANDARD.encode(&self.bytes));
        format!("{prefix}\n\n{footer}")
    }
}

struct Prepared {
    wire: TerminalUpdate,
    decoded: Vec<u8>,
    replacement: bool,
    append: String,
    processed: usize,
    footer: String,
    facts: ChatTerminal,
    charge: usize,
    revision: u64,
    length: usize,
}

impl Prepared {
    fn new(old: Option<&Terminal>, u: &Value, bytes: usize) -> Result<Self, ChatError> {
        let id = u["terminalId"].as_str().expect("checked terminal ID");
        let replacement = u["sessionUpdate"] == "terminal_update" && u.get("output").is_some();
        let data = if replacement { u["output"]["data"].as_str() } else { u["data"].as_str() };
        let old_length = if replacement { 0 } else { old.map_or(0, |t| t.bytes.len()) };
        let upper = data.map_or(0, |s| s.len().saturating_mul(3) / 4 + 3);
        if bytes.saturating_sub(old.map_or(0, |t| t.charge)).saturating_add(old_length).saturating_add(upper)
            > MEMORY_LIMIT
        {
            return Err(ChatIssue::MemoryLimit.into());
        }
        let decoded = data
            .map(|s| STANDARD.decode(s))
            .transpose()
            .map_err(|_| {
                ChatError::from(ChatIssue::RequestFailed {
                    detail: catch_domain::SystemText::verbatim("Invalid ACP terminal base64 output."),
                })
            })?
            .unwrap_or_default();
        let mut wire = old.map_or_else(|| TerminalUpdate::new(id), |t| t.wire.clone());
        if u["sessionUpdate"] == "terminal_update" {
            wire.apply_update(serde_json::from_value(u.clone())?);
        }
        wire.output = MaybeUndefined::Undefined;
        let pending = if replacement { &[][..] } else { old.map_or(&[][..], |t| &t.bytes[t.processed..]) };
        let mut tail = Vec::with_capacity(pending.len() + decoded.len());
        tail.extend_from_slice(pending);
        tail.extend_from_slice(&decoded);
        let (append, consumed) = readable(&tail);
        let processed = if replacement { consumed } else { old.map_or(0, |t| t.processed) + consumed };
        let utf16 = if replacement { 0 } else { old.and_then(|t| t.facts.output_utf16).unwrap_or(0) }
            + append.encode_utf16().count() as u32;
        let mut diagnostic = serde_json::to_value(&wire)?;
        let exit = &diagnostic["exitStatus"];
        let facts = ChatTerminal {
            output_utf16: Some(utf16),
            exit_code: exit["exitCode"].as_i64(),
            signal: exit["signal"].as_str().map(str::to_owned),
        };
        diagnostic["output"] = json!({"data":""});
        let footer = serde_json::to_string(&diagnostic)?;
        let length = old_length + decoded.len();
        let charge = serde_json::to_vec(&wire)?.len() + footer.len() + length + id.len() + 256;
        Ok(Self {
            wire,
            decoded,
            replacement,
            append,
            processed,
            footer,
            facts,
            charge,
            length,
            revision: old.map_or(1, |t| t.revision + 1),
        })
    }

    fn unchanged(&self, old: &Terminal) -> bool {
        self.wire == old.wire
            && if self.replacement { self.decoded == old.bytes } else { self.decoded.is_empty() }
    }
}

/// An incomplete suffix waits for the next byte chunk, while complete invalid sequences remain
/// visibly lossy. The original bytes are independently retained for exact raw diagnostics.
fn readable(mut bytes: &[u8]) -> (String, usize) {
    let original = bytes.len();
    let mut text = String::new();
    while !bytes.is_empty() {
        match std::str::from_utf8(bytes) {
            Ok(valid) => {
                text.push_str(valid);
                bytes = &[];
            }
            Err(error) => {
                text.push_str(
                    std::str::from_utf8(&bytes[..error.valid_up_to()]).expect("valid UTF-8 prefix"),
                );
                bytes = &bytes[error.valid_up_to()..];
                let Some(invalid) = error.error_len() else { break };
                text.push('\u{fffd}');
                bytes = &bytes[invalid..];
            }
        }
    }
    (text, original - bytes.len())
}

struct Owner {
    id: String,
    index: usize,
    item: ChatEntry,
    replace: Option<String>,
    charge: usize,
}

fn owner(
    s: &State,
    id: &str,
    tool: &Tool,
    old: Option<&Terminal>,
    next: &Prepared,
    terminal_id: &str,
) -> Owner {
    let key = format!("tool-{id}");
    let index = s.view.entries.iter().position(|e| e.id == key).expect("published terminal owner");
    let mut item = s.view.entries[index].clone();
    let previous = s.details.get(&key);
    let replacement = next.replacement || tool.rendered_terminal.as_deref() != Some(terminal_id);
    let replace = replacement.then(|| {
        let mut text =
            if next.replacement { String::new() } else { old.map_or_else(String::new, Terminal::prefix) };
        text.push_str(&next.append);
        text
    });
    let prefix = replace.as_deref().unwrap_or_else(|| previous.map_or("", |d| d.text.as_str()));
    let append = if replacement { "" } else { &next.append };
    let preview = catch_source::history::text_tail(prefix.chars().chain(append.chars()));
    item.text = preview.text;
    item.preview_truncated = Some(preview.truncated);
    item.detail_format = Some(ChatDetailFormat::Text);
    item.has_file_diff = Some(false);
    item.terminal = Some(next.facts.clone());
    let length = prefix.len() + append.len();
    item.detail_bytes =
        (length + 2 + next.footer.len() + next.length.div_ceil(3) * 4).min(u32::MAX as usize) as u32;
    let charge = item.memory_bytes() + length + next.facts.string_bytes();
    Owner { id: id.into(), index, item, replace, charge }
}

impl Projection {
    pub(crate) fn detail_raw(&self, key: &str, prefix: &str) -> Option<String> {
        let tool = self.tools.get(key.strip_prefix("tool-")?)?;
        Some(self.terminals.get(tool.rendered_terminal.as_ref()?)?.raw(prefix))
    }

    pub(super) fn terminal(&mut self, s: &mut State, u: &Value) -> Result<(), ChatError> {
        let Some(id) = u["terminalId"].as_str() else { return Ok(()) };
        let old = self.terminals.get(id);
        let next = Prepared::new(old, u, s.bytes)?;
        if old.is_some_and(|old| next.unchanged(old)) {
            return Ok(());
        }
        let owners: Vec<_> = self
            .tools
            .iter()
            .filter(|(_, t)| t.terminal_id.as_deref() == Some(id))
            .map(|(tool, t)| owner(s, tool, t, old, &next, id))
            .collect();
        let removed =
            old.map_or(0, |t| t.charge) + owners.iter().map(|o| self.tools[&o.id].rendered).sum::<usize>();
        let added = next.charge + owners.iter().map(|o| o.charge).sum::<usize>();
        let bytes = s.bytes.saturating_sub(removed).saturating_add(added);
        if bytes > MEMORY_LIMIT {
            return Err(ChatIssue::MemoryLimit.into());
        }
        // All cache and published owners pass admission together, before any byte or version moves.
        s.bytes = bytes;
        let mut buffer = if next.replacement {
            Vec::new()
        } else {
            self.terminals.remove(id).map_or_else(Vec::new, |t| t.bytes)
        };
        buffer.extend_from_slice(&next.decoded);
        for mut owner in owners {
            let key = format!("tool-{}", owner.id);
            let detail = s.details.entry(key).or_insert_with(|| RetainedDetail {
                text: String::new(),
                revision: None,
                format: None,
                terminal: None,
            });
            if let Some(text) = owner.replace {
                detail.text = text;
            } else {
                detail.text.push_str(&next.append);
            }
            s.next_detail_revision += 1;
            detail.revision = Some(format!("detail-{}", s.next_detail_revision));
            detail.format = Some(ChatDetailFormat::Text);
            detail.terminal = Some(next.facts.clone());
            owner.item.detail_revision = detail.revision.clone();
            s.view.entries[owner.index] = owner.item;
            s.changes.record(owner.index, None);
            let tool = self.tools.get_mut(&owner.id).expect("terminal owner");
            tool.rendered = owner.charge;
            tool.rendered_terminal = Some(id.into());
            tool.terminal_revision = Some(next.revision);
        }
        self.terminals.insert(
            id.into(),
            Terminal {
                wire: next.wire,
                bytes: buffer,
                processed: next.processed,
                footer: next.footer,
                charge: next.charge,
                facts: next.facts,
                revision: next.revision,
            },
        );
        Ok(())
    }
}
