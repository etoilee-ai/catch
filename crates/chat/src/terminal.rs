//! Read-only terminal output emitted by the bundled adapter, not client terminal execution.
use catch_domain::{ChatDetailFormat, ChatTerminal};
use serde_json::{Value, json};

use super::state::{RetainedDetail, State};

fn metadata<'a>(update: &'a Value, key: &str, tool_id: &str) -> Option<&'a Value> {
    update.get("_meta")?.get(key).filter(|value| value["terminal_id"].as_str() == Some(tool_id))
}

/// Footer and typed facts share one shape check, so an unknown exit never yields a guessed outcome.
fn known_exit(exit: &Value) -> bool {
    exit.get("exit_code").is_some_and(|value| value.is_null() || value.is_i64())
        && exit.get("signal").is_some_and(|value| value.is_null() || value.is_string())
        && exit.as_object().is_some_and(|fields| {
            fields.keys().all(|key| matches!(key.as_str(), "terminal_id" | "exit_code" | "signal"))
        })
}

fn exit_footer(exit: &Value) -> String {
    let payload = if known_exit(exit) {
        json!({"exit_code":exit["exit_code"], "signal":exit["signal"]})
    } else {
        // Unknown extensions remain inspectable without becoming guessed terminal facts.
        exit.clone()
    };
    format!("\n\n{payload}")
}

fn facts(previous: Option<&ChatTerminal>, chunks: &[&str], exit: Option<&Value>) -> ChatTerminal {
    let mut facts =
        previous.cloned().unwrap_or(ChatTerminal { output_utf16: Some(0), exit_code: None, signal: None });
    facts.output_utf16 = Some(
        facts.output_utf16.unwrap_or(0)
            + chunks.iter().map(|chunk| chunk.encode_utf16().count() as u32).sum::<u32>(),
    );
    if let Some(exit) = exit {
        let known = known_exit(exit);
        facts.exit_code = exit["exit_code"].as_i64().filter(|_| known);
        facts.signal = exit["signal"].as_str().filter(|_| known).map(str::to_owned);
    }
    facts
}

pub(super) struct TerminalDetail<'a> {
    chunks: [&'a str; 2],
    footer: Option<String>,
    created: bool,
    output_len: usize,
    full_len: usize,
    pub changed: bool,
    pub facts: ChatTerminal,
}

impl<'a> TerminalDetail<'a> {
    pub fn prepare(state: &State, id: &str, update: &'a Value) -> Option<Self> {
        let tool_id = update["toolCallId"].as_str()?;
        let reference = update["content"].as_array().is_some_and(|blocks| {
            blocks.iter().any(|block| block["type"] == "terminal" && block["terminalId"] == tool_id)
        });
        let chunks = ["terminal_output", "terminal_output_delta"].map(|key| {
            metadata(update, key, tool_id).and_then(|output| output["data"].as_str()).unwrap_or_default()
        });
        let exit = metadata(update, "terminal_exit", tool_id);
        let footer = exit.map(exit_footer);
        let emitted = reference
            || ["terminal_info", "terminal_output", "terminal_output_delta", "terminal_exit"]
                .iter()
                .any(|key| metadata(update, key, tool_id).is_some());
        if !emitted && !state.terminal_output.contains_key(id) {
            return None;
        }
        let created = !state.terminal_output.contains_key(id);
        let old = state.details.get(id);
        let old_facts = old.and_then(|detail| detail.terminal.as_ref());
        let facts = facts(old_facts, &chunks, exit);
        let facts_changed = old_facts.map_or_else(|| footer.is_some(), |previous| *previous != facts);
        let output_len = state.terminal_output.get(id).copied().unwrap_or(0);
        let changed = if created {
            old.is_none_or(|detail| {
                facts_changed
                    || detail.format != Some(ChatDetailFormat::Text)
                    || !detail.text.bytes().eq(chunks
                        .iter()
                        .flat_map(|chunk| chunk.bytes())
                        .chain(footer.as_deref().unwrap_or_default().bytes()))
            })
        } else {
            facts_changed
                || chunks.iter().any(|chunk| !chunk.is_empty())
                || footer
                    .as_ref()
                    .is_some_and(|footer| old.expect("terminal detail").text[output_len..] != *footer)
        };
        let suffix = footer.as_ref().map_or_else(
            || if created { 0 } else { old.expect("terminal detail").text.len() - output_len },
            String::len,
        );
        let full_len = output_len + chunks.iter().map(|chunk| chunk.len()).sum::<usize>() + suffix;
        Some(Self { chunks, footer, created, output_len, full_len, changed, facts })
    }

    pub fn memory_bytes(&self, id: &str) -> usize {
        self.full_len + self.facts.string_bytes() + if self.created { 256 + id.len() * 2 } else { 0 }
    }

    pub fn preview(&self, state: &State, id: &str) -> catch_source::history::Preview {
        let old = state.details.get(id).map_or("", |detail| detail.text.as_str());
        let prefix = if self.created { "" } else { &old[..self.output_len] };
        // Reverse iteration retains the output tail without scanning or cloning the whole body.
        catch_source::history::text_tail(
            prefix.chars().chain(self.chunks[0].chars()).chain(self.chunks[1].chars()),
        )
    }

    pub fn commit(self, state: &mut State, id: &str) {
        if self.created {
            let revision = state.details.get(id).and_then(|detail| detail.revision.clone());
            state.details.insert(
                id.to_owned(),
                RetainedDetail {
                    text: String::new(),
                    revision,
                    format: Some(ChatDetailFormat::Text),
                    terminal: None,
                },
            );
            state.terminal_output.insert(id.to_owned(), 0);
        }
        let full = &mut state.details.get_mut(id).expect("terminal owns admitted detail").text;
        let mut output_len = self.output_len;
        for chunk in self.chunks {
            full.insert_str(output_len, chunk);
            output_len += chunk.len();
        }
        if let Some(footer) = self.footer {
            full.truncate(output_len);
            full.push_str(&footer);
        }
        *state.terminal_output.get_mut(id).expect("admitted terminal boundary") = output_len;
        state.details.get_mut(id).expect("admitted terminal facts").terminal = Some(self.facts);
    }
}
