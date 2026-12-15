//! The turns this launch saw start and end that the writer will record (ADR-0007). 要处理 reads
//! them over what the writer stored so far, so a turn shows as the live connections already do
//! while its write waits behind a sync or is tried again after a failure.

use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};

use catch_domain::{ChatRun, ChatRunEvent};

/// The latest such turn of each conversation, without what the user did about it.
#[derive(Default)]
pub(super) struct SeenRuns(Mutex<HashMap<(String, String), ChatRun>>);

impl SeenRuns {
    pub(super) fn remember(&self, event: &ChatRunEvent) {
        let mut runs = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        match event {
            ChatRunEvent::Started { agent, session_id, at } => {
                let run = ChatRun {
                    agent: agent.clone(),
                    session_id: session_id.clone(),
                    started_at: *at,
                    ended_at: None,
                    end: None,
                    viewed_at: None,
                    ignored_at: None,
                };
                runs.insert((agent.clone(), session_id.clone()), run);
            }
            // The writer drops the end of a turn whose start it did not take, and so does this.
            ChatRunEvent::Ended { agent, session_id, at, end } => {
                if let Some(run) = runs.get_mut(&(agent.clone(), session_id.clone())) {
                    run.ended_at = Some(*at);
                    run.end = Some(end.clone());
                }
            }
        }
    }

    /// The writer refused `event`, a start it took no change for, so the conversation goes back to
    /// what is stored, unless a later start or end already replaced what `event` remembered.
    pub(super) fn forget(&self, event: &ChatRunEvent) {
        let mut runs = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let (key, still) = match event {
            ChatRunEvent::Started { agent, session_id, at } => {
                let key = (agent.clone(), session_id.clone());
                let still = runs.get(&key).is_some_and(|run| run.started_at == *at);
                (key, still)
            }
            ChatRunEvent::Ended { agent, session_id, at, .. } => {
                let key = (agent.clone(), session_id.clone());
                let still = runs.get(&key).is_some_and(|run| run.ended_at == Some(*at));
                (key, still)
            }
        };
        if still {
            runs.remove(&key);
        }
    }

    pub(super) fn list(&self) -> Vec<ChatRun> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).values().cloned().collect()
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use catch_domain::{ChatPhase, ChatRunEnd, ChatSnapshot, HostEnv};

    use super::*;
    use crate::{Chats, State};

    fn view(session_id: &str) -> ChatSnapshot {
        ChatSnapshot {
            runtime_id: format!("runtime-{session_id}"),
            agent: "codex".into(),
            session_id: Some(session_id.into()),
            cwd: "/work".into(),
            phase: ChatPhase::Ready,
            turn: 0,
            can_steer: false,
            streaming_entry_id: None,
            entries: Vec::new(),
            history_notice: None,
            requests: Vec::new(),
            error: None,
            auth_required: false,
            stop_reason: None,
        }
    }

    #[test]
    fn a_turn_is_seen_as_it_ends_and_only_when_the_writer_takes_it() {
        let chats = Chats::new(HostEnv::default(), PathBuf::new(), || {}).with_runs(
            |event| !matches!(event, ChatRunEvent::Started { session_id, .. } if session_id == "refused"),
        );
        for id in ["taken", "refused"] {
            let live = chats.live(State::new(view(id)));
            live.edit(|s| s.view.phase = ChatPhase::Running);
            live.edit(|s| {
                s.run_end = Some(ChatRunEnd::Completed);
                s.view.phase = ChatPhase::Ready;
            });
        }
        let seen = chats.seen_runs();
        assert_eq!(seen.len(), 1);
        assert_eq!(
            (seen[0].session_id.as_str(), seen[0].end.clone()),
            ("taken", Some(ChatRunEnd::Completed))
        );
    }
}
