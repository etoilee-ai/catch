//! Retained detail is prepared without changing the transcript or its memory admission.
use catch_domain::{ChatDetailFormat, ChatTerminal};
use catch_source::history::Preview;
use serde_json::Value;

use super::{
    ChatError,
    state::{RetainedDetail, State},
    terminal::TerminalDetail,
};

enum DetailBody<'a> {
    Raw(RetainedDetail),
    Terminal(TerminalDetail<'a>),
}

pub(super) struct ToolDetail<'a> {
    pub preview: Option<Preview>,
    pub interpretation: Option<(Option<ChatDetailFormat>, Option<bool>)>,
    pub removed: usize,
    pub added: usize,
    changed: bool,
    body: Option<DetailBody<'a>>,
}

impl<'a> ToolDetail<'a> {
    pub fn prepare(state: &State, id: &str, update: &'a Value) -> Result<Self, ChatError> {
        let removed = state.details.get(id).map_or(0, |detail| {
            detail.text.len() + detail.terminal.as_ref().map_or(0, catch_domain::ChatTerminal::string_bytes)
        });
        if let Some(terminal) = TerminalDetail::prepare(state, id, update) {
            return Ok(Self {
                preview: Some(terminal.preview(state, id)),
                interpretation: Some((Some(ChatDetailFormat::Text), Some(false))),
                removed,
                added: terminal.memory_bytes(id),
                changed: terminal.changed,
                body: Some(DetailBody::Terminal(terminal)),
            });
        }
        let output = update
            .get("content")
            .filter(|value| !value.is_null() && !value.as_array().is_some_and(Vec::is_empty))
            .or_else(|| update.get("rawOutput").filter(|value| !value.is_null()));
        let value = output.or_else(|| {
            (!state.details.contains_key(id))
                .then(|| update.get("rawInput").filter(|value| !value.is_null()))
                .flatten()
        });
        let Some(value) = value else {
            return Ok(Self {
                preview: None,
                interpretation: None,
                removed: 0,
                added: 0,
                changed: false,
                body: None,
            });
        };
        let full = match value.as_str() {
            Some(text) => text.to_owned(),
            None => serde_json::to_string_pretty(value)?,
        };
        let format = value.is_string().then_some(ChatDetailFormat::Text);
        let changed = state
            .details
            .get(id)
            .is_none_or(|old| old.text != full || old.format != format || old.terminal.is_some());
        let has_file_diff = if value.is_string() {
            Some(false)
        } else {
            output.and_then(|value| catch_source::history::has_file_diff(value).then_some(true))
        };
        Ok(Self {
            preview: Some(catch_source::history::preview(value, &full)),
            interpretation: Some((format, has_file_diff)),
            removed,
            added: full.len(),
            changed,
            body: Some(DetailBody::Raw(RetainedDetail {
                text: full,
                revision: state.details.get(id).and_then(|old| old.revision.clone()),
                format,
                terminal: None,
            })),
        })
    }

    pub fn terminal<'b>(&'b self, state: &'b State, id: &str) -> Option<&'b ChatTerminal> {
        match self.body.as_ref() {
            Some(DetailBody::Raw(detail)) => detail.terminal.as_ref(),
            Some(DetailBody::Terminal(detail)) => Some(&detail.facts),
            None => state.details.get(id).and_then(|detail| detail.terminal.as_ref()),
        }
    }

    pub fn commit(&mut self, state: &mut State, id: &str) -> Option<String> {
        match self.body.take()? {
            DetailBody::Raw(body) => {
                state.details.insert(id.to_owned(), body);
            }
            DetailBody::Terminal(body) => body.commit(state, id),
        }
        self.changed.then(|| {
            state.next_detail_revision += 1;
            let revision = state.next_detail_revision.to_string();
            state.details.get_mut(id).expect("admitted detail").revision = Some(revision.clone());
            revision
        })
    }
}
