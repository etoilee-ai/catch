//! Records native chat activity; catch-query reads the resulting attention list.

use catch_domain::{AttentionItem, ChatRun, ChatRunEvent, ChatSnapshot};
use catch_store::Reader;

use crate::{Edit, Engine, EngineError};

impl Edit<'_> {
    /// Remembers that a turn Catch runs started or ended.
    pub fn record_chat_run(&mut self, event: &ChatRunEvent) -> Result<(), EngineError> {
        match event {
            ChatRunEvent::Started { agent, session_id, at } => {
                self.engine.store.start_chat_run(agent, session_id, *at)?;
            }
            ChatRunEvent::Ended { agent, session_id, at, end } => {
                self.engine.store.end_chat_run(agent, session_id, *at, end)?;
            }
        }
        Ok(())
    }

    /// The user has the conversation open, so whatever its turn did so far is seen.
    pub fn view_chat(&mut self, agent: &str, session_id: &str) -> Result<(), EngineError> {
        Ok(self.engine.store.view_chat(agent, session_id, crate::now())?)
    }

    /// The user ignored the conversation; a turn Catch starts in it later brings it back.
    pub fn ignore_chat(&mut self, agent: &str, session_id: &str) -> Result<(), EngineError> {
        Ok(self.engine.store.ignore_chat(agent, session_id, crate::now())?)
    }
}

impl Engine {
    /// Turns that were running when Catch last quit ended then: no process of this launch has them.
    /// `keep` are this launch's turns that a writer opened again after a panic or a recovery finds
    /// unfinished: its chats still run them, or their ends are still to be written.
    pub(crate) fn end_quit_chat_runs(
        &mut self,
        keep: &std::collections::HashSet<(String, String)>,
    ) -> Result<(), EngineError> {
        Ok(self.store.end_quit_chat_runs(crate::now(), keep)?)
    }
}

/// The conversations that need the user, most urgent first: waiting for the user, failed,
/// interrupted, finished, running; the newest first within each. `live` is every open connection
/// and `seen` the turns this launch saw (`Chats::seen_runs`, read after `live`).
pub fn attention(
    reader: &Reader,
    live: &[ChatSnapshot],
    seen: &[ChatRun],
) -> Result<Vec<AttentionItem>, EngineError> {
    Ok(catch_query::attention::attention_at(reader, live, seen, crate::now())?)
}
