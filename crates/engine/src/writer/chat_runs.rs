//! The native chat turns this launch hands the writer (ADR-0007). Their starts and ends wait in one
//! queue, in the order they came, and the writer's thread writes them each time it takes changes,
//! so a writer that panics or recovers loses none and a start is stored before its end. A writer
//! opened again within the launch ends as quit only the turns of earlier launches: this launch's
//! chats still run theirs and record how they end. Which launch a turn belongs to is kept here,
//! not read from its time, which a clock set back would misplace.

use std::collections::{HashSet, VecDeque};
use std::sync::PoisonError;

use catch_domain::{ChatRunEvent, WriteRefusal};

use super::{BackgroundWriter, ring};
use crate::runtime_log::{Event, record};
use crate::{Engine, EngineError};

/// What the writer must know of this launch's turns.
#[derive(Default)]
pub(super) struct LaunchRuns {
    /// Turns this launch started that have not ended, by agent and conversation.
    running: HashSet<(String, String)>,
    /// Starts and ends not written yet, in the order they came.
    pending: VecDeque<ChatRunEvent>,
}

impl BackgroundWriter {
    /// Hands a turn's start or end to the writer for 要处理: the writer's thread writes it the next
    /// time it takes changes. One whose write fails stays queued, ahead of those that came after
    /// it, and is written again the next time, so the app keeps showing what it handed over. A
    /// start the writer refuses now is not tracked, so that conversation stays out of 要处理, and
    /// its end records nothing. An end is not refused: one that comes while the writer starts
    /// again after a panic or recovers is written once it takes changes again, so the turn keeps
    /// how it ended.
    pub fn record_chat_run(&self, event: ChatRunEvent) -> Result<(), WriteRefusal> {
        let started = matches!(event, ChatRunEvent::Started { .. });
        if started && let Some(refusal) = self.refusal() {
            return Err(refusal);
        }
        let key = key(&event);
        // One step with queuing, so a writer that opens finds every turn of this launch running
        // or with its end still to write.
        let queued = self.with_runs(|runs| {
            if started {
                runs.running.insert(key);
            } else if !runs.running.remove(&key) {
                return false;
            }
            runs.pending.push_back(event);
            true
        });
        if queued {
            ring(&self.flags.edited, &self.bell);
        }
        Ok(())
    }

    /// Writes the queued starts and ends in the order they came; each leaves the queue once it is
    /// written. A write that fails keeps that event and those after it, so neither one is lost nor
    /// an end written before its start. Returns whether one was written.
    pub(super) fn write_chat_runs(&self, engine: &mut Engine) -> bool {
        let mut wrote = false;
        while let Some(event) = self.with_runs(|runs| runs.pending.front().cloned()) {
            if engine.edit(|edit| edit.record_chat_run(&event)).is_err() {
                // This write fails only with the store, as the user's changes do, and works again
                // with it: a busy or full store frees up, and damage is recovered or a restart
                // opens a new engine. So the event waits instead of being dropped.
                record(Event::ChatRunWriteFailed);
                break;
            }
            // Only this thread takes events out, so the front is still the event just written.
            self.with_runs(|runs| runs.pending.pop_front());
            wrote = true;
        }
        wrote
    }

    /// Ends as quit the turns of earlier launches that never ended: every unfinished turn but
    /// those this launch's chats still run and those whose start or end waits to be written.
    pub(super) fn end_earlier_launches_runs(&self, engine: &mut Engine) -> Result<(), EngineError> {
        let keep = self.with_runs(|runs| {
            let mut keep = runs.running.clone();
            keep.extend(runs.pending.iter().map(key));
            keep
        });
        engine.end_quit_chat_runs(&keep)
    }

    /// Whether a turn's start or end waits to be written, which a sync gives way to as to the
    /// user's changes.
    pub(super) fn chat_runs_queued(&self) -> bool {
        self.with_runs(|runs| !runs.pending.is_empty())
    }

    fn with_runs<T>(&self, f: impl FnOnce(&mut LaunchRuns) -> T) -> T {
        f(&mut self.chat_runs.lock().unwrap_or_else(PoisonError::into_inner))
    }
}

fn key(event: &ChatRunEvent) -> (String, String) {
    match event {
        ChatRunEvent::Started { agent, session_id, .. } | ChatRunEvent::Ended { agent, session_id, .. } => {
            (agent.clone(), session_id.clone())
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use catch_domain::{ChatRunEnd, Millis, WriteRefusal};

    use super::*;
    use crate::Engine;

    fn started(session_id: &str, at: Millis) -> ChatRunEvent {
        ChatRunEvent::Started { agent: "codex".into(), session_id: session_id.into(), at }
    }

    fn ended(session_id: &str, at: Millis) -> ChatRunEvent {
        ChatRunEvent::Ended {
            agent: "codex".into(),
            session_id: session_id.into(),
            at,
            end: ChatRunEnd::Completed,
        }
    }

    /// When the stored turn of `session_id` ended and how, if it is stored.
    fn stored(engine: &Engine, session_id: &str) -> Option<(Option<Millis>, Option<ChatRunEnd>)> {
        let runs = engine.store.reader().chat_runs().unwrap();
        runs.into_iter().find(|run| run.session_id == session_id).map(|run| (run.ended_at, run.end))
    }

    fn writer(data: &Path) -> (BackgroundWriter, Engine) {
        let host = crate::test_support::host(data);
        let (writer, _) = BackgroundWriter::new(data.into(), host.clone(), Vec::new().into());
        (writer, Engine::new(catch_store::Writer::open(data).unwrap(), Vec::new(), host))
    }

    #[test]
    fn an_ending_held_while_the_writer_recovers_is_written_once_it_takes_changes_again() {
        let data = tempfile::tempdir().unwrap();
        let (writer, mut engine) = writer(data.path());
        let _accepting = writer.accept_edits();
        writer.record_chat_run(started("s", 10)).unwrap();
        writer.run_edits(&mut engine);
        // Recovery refuses changes on the engine it keeps, without opening a new one.
        writer.refuse_during_recovery(&WriteRefusal::Opening);
        writer.record_chat_run(ended("s", 20)).unwrap();
        writer.allow_after_recovery();
        writer.run_edits(&mut engine);
        assert_eq!(stored(&engine, "s"), Some((Some(20), Some(ChatRunEnd::Completed))));
    }

    #[test]
    fn an_ending_whose_write_failed_stays_queued_and_is_not_ended_as_quit_meanwhile() {
        let data = tempfile::tempdir().unwrap();
        let (writer, mut engine) = writer(data.path());
        let _accepting = writer.accept_edits();
        // A turn of an earlier launch that never ended.
        engine.store.start_chat_run("codex", "earlier", 1).unwrap();
        writer.record_chat_run(started("s", 10)).unwrap();
        writer.run_edits(&mut engine);
        writer.record_chat_run(ended("s", 20)).unwrap();
        // The engine writes nothing, as when the store fails under it.
        engine.restart_required = true;
        writer.run_edits(&mut engine);
        assert_eq!(stored(&engine, "s"), Some((None, None)), "the ending waits to be written again");
        engine.restart_required = false;
        // A writer that opens again meanwhile ends only the earlier launch's turn.
        writer.end_earlier_launches_runs(&mut engine).unwrap();
        writer.run_edits(&mut engine);
        assert_eq!(stored(&engine, "earlier").map(|(_, end)| end), Some(Some(ChatRunEnd::Quit)));
        assert_eq!(stored(&engine, "s"), Some((Some(20), Some(ChatRunEnd::Completed))));
    }
}
