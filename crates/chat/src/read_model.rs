//! Recorded history is preferred; an unavailable baseline leaves ACP replay visible with its reason.
use catch_domain::{ChatHistory, ChatKind, ChatPhase, ChatReplyStage, HistoryIssue, HistoryNotice};

use super::{
    ChatError,
    state::{MEMORY_LIMIT, State, entry},
};

/// The synchronous reader's result, without coupling the runtime to the engine.
pub enum ChatBaseline {
    Recorded(ChatHistory),
    Replay { reason: HistoryIssue },
}

impl State {
    pub(super) fn streaming_entry_id(&self) -> Option<String> {
        if !matches!(self.view.phase, ChatPhase::Connecting | ChatPhase::Running | ChatPhase::Cancelling)
            || (self.view.phase == ChatPhase::Connecting && self.recorded_history && !self.protocol_v2)
            || self.view.entries.len() <= self.live_start
        {
            return None;
        }
        // Only the post-baseline tail can receive another matching provider text chunk.
        self.view
            .entries
            .last()
            .filter(|entry| {
                matches!(entry.kind, ChatKind::Assistant | ChatKind::Thought) && entry.reply_stage.is_none()
            })
            .map(|entry| entry.id.clone())
    }

    pub(super) fn seed_baseline(&mut self, baseline: ChatBaseline) -> Result<(), ChatError> {
        match baseline {
            ChatBaseline::Recorded(history) => self.seed_history(history),
            ChatBaseline::Replay { reason } => self.notice(HistoryNotice::Replay { reason }),
        }
    }

    fn notice(&mut self, notice: HistoryNotice) -> Result<(), ChatError> {
        self.reserve(notice.memory_bytes())?;
        self.view.history_notice = Some(notice);
        Ok(())
    }

    pub(super) fn text_chunk(
        &mut self,
        kind: ChatKind,
        text: &str,
        message_id: Option<&str>,
    ) -> Result<(), ChatError> {
        self.reserve(text.len())?;
        let can_append = self.view.entries.len() > self.live_start;
        if let Some(last) = self
            .view
            .entries
            .last_mut()
            .filter(|e| can_append && e.kind == kind && e.message_id.as_deref() == message_id)
        {
            let from = last.text.len();
            last.text.push_str(text);
            self.changes.record(self.view.entries.len() - 1, Some(from));
        } else {
            self.mark_interim_reply();
            self.reserve(256 + message_id.map_or(0, str::len))?;
            let id = format!("text-{}", self.view.entries.len());
            let mut message = entry(id, kind, text.to_owned());
            message.message_id = message_id.map(str::to_owned);
            self.view.entries.push(message);
            self.changes.record(self.view.entries.len() - 1, None);
        }
        Ok(())
    }

    pub(super) fn seed_history(&mut self, history: ChatHistory) -> Result<(), ChatError> {
        let bytes = history.entries.iter().map(catch_domain::ChatEntry::memory_bytes).sum::<usize>()
            + history.notice.as_ref().map_or(0, HistoryNotice::memory_bytes);
        if bytes > MEMORY_LIMIT.saturating_sub(self.bytes) {
            let archived = match history.notice {
                Some(HistoryNotice::Archive { reason }) => Some(reason),
                _ => None,
            };
            return self.notice(HistoryNotice::ReplayLimit { archived });
        }
        self.reserve(bytes)?;
        self.view.entries = history.entries;
        self.view.history_notice = history.notice;
        self.recorded_history = true;
        self.live_start = self.view.entries.len();
        Ok(())
    }

    pub(super) fn finish_loading(&mut self) -> Result<(), ChatError> {
        // V2 seals history at seed_history or replay_complete; live output can precede setup's reply.
        if self.protocol_v2 {
            return Ok(());
        }
        self.finish_history()
    }

    pub(super) fn finish_history(&mut self) -> Result<(), ChatError> {
        if !self.recorded_history {
            self.settle_prompt()?;
        }
        // A live message cannot append to a same-role message from either history reader.
        self.live_start = self.view.entries.len();
        Ok(())
    }

    pub(super) fn mark_interim_reply(&mut self) {
        let Some(index) = self.view.entries.len().checked_sub(1) else { return };
        let restoring =
            self.protocol_v2 && self.view.phase == ChatPhase::Connecting && self.observing_foreground;
        if (self.view.phase != ChatPhase::Running && !restoring) || index < self.live_start {
            return;
        }
        let last = &mut self.view.entries[index];
        if last.kind == ChatKind::Assistant && last.reply_stage.is_none() {
            last.reply_stage = Some(ChatReplyStage::Interim);
            self.changes.record(index, None);
        }
    }
}
