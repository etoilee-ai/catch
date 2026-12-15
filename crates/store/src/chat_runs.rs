//! The turns Catch ran through native chat and what the user did about them (ADR-0007). Only times
//! and how a turn ended are stored; the conversation's words stay in the agent's own records.

use std::collections::HashSet;

use catch_domain::{ChatFailure, ChatIssue, ChatRun, ChatRunEnd, Millis};
use rusqlite::params;

use crate::{Reader, Result, Writer};

impl Reader {
    /// Every conversation Catch has run a turn in.
    pub fn chat_runs(&self) -> Result<Vec<ChatRun>> {
        let mut stmt = self.conn.prepare(
            "SELECT agent, session_id, started_at, ended_at, ending, reason, viewed_at, ignored_at, reason_issue
             FROM settings.chat_run",
        )?;
        let rows = stmt.query_map([], |row| {
            let reason = row.get::<_, Option<String>>(5)?.unwrap_or_default();
            // A turn recorded before Catch kept a code for why it ended has only text: a failed one
            // reads as failing for an unknown reason, a lost one keeps the text as a diagnostic.
            let issue = row
                .get::<_, Option<String>>(8)?
                .and_then(|issue| serde_json::from_str::<ChatIssue>(&issue).ok());
            let end = row.get::<_, Option<String>>(4)?.map(|ending| match ending.as_str() {
                "completed" => ChatRunEnd::Completed,
                "failed" => ChatRunEnd::Failed { reason: issue },
                "lost" => ChatRunEnd::Lost {
                    reason: issue.map_or(ChatFailure::Diagnostic { message: reason }, |reason| {
                        ChatFailure::ChatIssue { reason }
                    }),
                },
                "quit" => ChatRunEnd::Quit,
                _ => ChatRunEnd::Stopped,
            });
            Ok(ChatRun {
                agent: row.get(0)?,
                session_id: row.get(1)?,
                started_at: row.get(2)?,
                ended_at: row.get(3)?,
                end,
                viewed_at: row.get(6)?,
                ignored_at: row.get(7)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

impl Writer {
    /// A turn started in the conversation; it replaces what was known of the previous one.
    pub fn start_chat_run(&mut self, agent: &str, session_id: &str, at: Millis) -> Result<()> {
        self.conn_mut().execute(
            "INSERT INTO settings.chat_run (agent, session_id, started_at) VALUES (?1, ?2, ?3)
             ON CONFLICT (agent, session_id)
             DO UPDATE SET started_at = ?3, ended_at = NULL, ending = NULL, reason = NULL, reason_issue = NULL",
            params![agent, session_id, at],
        )?;
        Ok(())
    }

    /// The conversation's running turn ended.
    pub fn end_chat_run(
        &mut self,
        agent: &str,
        session_id: &str,
        at: Millis,
        end: &ChatRunEnd,
    ) -> Result<()> {
        let (ending, reason, issue) = ending(end);
        let issue = issue
            .map(serde_json::to_string)
            .transpose()
            .map_err(|error| crate::StoreError::Corrupt(error.to_string()))?;
        self.conn_mut().execute(
            "UPDATE settings.chat_run SET ended_at = ?3, ending = ?4, reason = ?5, reason_issue = ?6
             WHERE agent = ?1 AND session_id = ?2 AND ended_at IS NULL",
            params![agent, session_id, at, ending, reason, issue],
        )?;
        Ok(())
    }

    /// Turns that never ended, other than `keep`, this launch's own, were running when Catch last
    /// quit: no process of this launch runs them.
    pub fn end_quit_chat_runs(&mut self, at: Millis, keep: &HashSet<(String, String)>) -> Result<()> {
        let tx = self.conn_mut().transaction()?;
        let unfinished: Vec<(String, String)> = tx
            .prepare("SELECT agent, session_id FROM settings.chat_run WHERE ended_at IS NULL")?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        for (agent, session_id) in unfinished.iter().filter(|key| !keep.contains(*key)) {
            tx.execute(
                "UPDATE settings.chat_run SET ended_at = ?1, ending = 'quit' WHERE agent = ?2 AND session_id = ?3",
                params![at, agent, session_id],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// The user has the conversation open in Catch. Only conversations Catch ran are tracked.
    pub fn view_chat(&mut self, agent: &str, session_id: &str, at: Millis) -> Result<()> {
        self.conn_mut().execute(
            "UPDATE settings.chat_run SET viewed_at = ?3 WHERE agent = ?1 AND session_id = ?2",
            params![agent, session_id, at],
        )?;
        Ok(())
    }

    /// The user ignored the conversation in 要处理.
    pub fn ignore_chat(&mut self, agent: &str, session_id: &str, at: Millis) -> Result<()> {
        self.conn_mut().execute(
            "UPDATE settings.chat_run SET ignored_at = ?3 WHERE agent = ?1 AND session_id = ?2",
            params![agent, session_id, at],
        )?;
        Ok(())
    }
}

fn ending(end: &ChatRunEnd) -> (&'static str, Option<String>, Option<&ChatIssue>) {
    match end {
        ChatRunEnd::Completed => ("completed", None, None),
        ChatRunEnd::Failed { reason } => {
            ("failed", reason.as_ref().map(ToString::to_string), reason.as_ref())
        }
        ChatRunEnd::Stopped => ("stopped", None, None),
        ChatRunEnd::Lost { reason: ChatFailure::Diagnostic { message } } => {
            ("lost", Some(message.clone()), None)
        }
        ChatRunEnd::Lost { reason: ChatFailure::ChatIssue { reason } } => {
            ("lost", Some(reason.to_string()), Some(reason))
        }
        ChatRunEnd::Quit => ("quit", None, None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(writer: &Writer) -> ChatRun {
        writer.reader().chat_runs().unwrap().remove(0)
    }

    #[test]
    fn a_new_turn_replaces_how_the_last_one_ended_and_keeps_what_the_user_did() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        writer.start_chat_run("codex", "s1", 10).unwrap();
        writer
            .end_chat_run("codex", "s1", 20, &ChatRunEnd::Failed { reason: Some(ChatIssue::MaxTokens) })
            .unwrap();
        writer.view_chat("codex", "s1", 25).unwrap();
        writer.ignore_chat("codex", "s1", 26).unwrap();
        assert_eq!(run(&writer).end, Some(ChatRunEnd::Failed { reason: Some(ChatIssue::MaxTokens) }));

        writer.start_chat_run("codex", "s1", 30).unwrap();
        let next = run(&writer);
        assert_eq!((next.started_at, next.ended_at, next.end), (30, None, None));
        assert_eq!((next.viewed_at, next.ignored_at), (Some(25), Some(26)));
    }

    #[test]
    fn a_turn_ends_once_and_only_turns_still_running_end_as_quit() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        writer.start_chat_run("codex", "done", 10).unwrap();
        writer.end_chat_run("codex", "done", 20, &ChatRunEnd::Completed).unwrap();
        writer.end_chat_run("codex", "done", 25, &ChatRunEnd::Stopped).unwrap();
        writer.start_chat_run("claude-code", "running", 15).unwrap();
        writer.start_chat_run("codex", "this launch", 30).unwrap();
        let running = HashSet::from([("codex".to_owned(), "this launch".to_owned())]);
        writer.end_quit_chat_runs(40, &running).unwrap();

        let mut runs = writer.reader().chat_runs().unwrap();
        runs.sort_by(|a, b| a.session_id.cmp(&b.session_id));
        assert_eq!((runs[0].ended_at, runs[0].end.clone()), (Some(20), Some(ChatRunEnd::Completed)));
        assert_eq!((runs[1].ended_at, runs[1].end.clone()), (Some(40), Some(ChatRunEnd::Quit)));
        assert_eq!((runs[2].ended_at, runs[2].end.clone()), (None, None));
    }

    #[test]
    fn viewing_a_conversation_catch_never_ran_stores_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        writer.view_chat("codex", "terminal", 10).unwrap();
        writer.ignore_chat("codex", "terminal", 10).unwrap();
        assert!(writer.reader().chat_runs().unwrap().is_empty());
    }
}
