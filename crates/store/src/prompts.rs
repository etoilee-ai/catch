//! What the user sent agents, for 我的提示词, and what they decided about which sentences are
//! common. The sentences themselves are compared in `catch-engine`; this module stores and reads.

use std::collections::HashMap;

use catch_domain::{AgentId, Millis};
use rusqlite::params;

use crate::search::SHOWN;
use crate::{Reader, Result, Writer};

/// One prompt the user typed in a conversation's main thread.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredPrompt {
    pub agent: AgentId,
    pub session_id: String,
    pub record_id: String,
    /// `""` for an unclassified conversation.
    pub project_id: String,
    pub text: String,
    pub at: Option<Millis>,
}

/// What the user decided about a sentence in 常用.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PromptChoice {
    /// Marked as common, however often it was sent.
    Marked,
    /// Found repeated, and taken out of 常用 by the user.
    Removed,
    /// Put back or unmarked: left to Catch's rules again.
    Automatic,
}

/// A decision about a wording, and when it was made among the others.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PromptDecision {
    pub choice: PromptChoice,
    /// Larger for a later decision.
    pub decided: i64,
}

impl Reader {
    /// Every prompt of the user in a conversation's main thread, most recent first. Conversations
    /// of hidden projects and archived ones stay out, as they do of lists and search.
    pub fn user_prompts(&self) -> Result<Vec<StoredPrompt>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT m.agent, m.session_id, coalesce(s.project_id, ''), m.text, m.at, m.file_id, m.seq
             FROM idx.message m
             JOIN idx.visible_session s ON s.agent = m.agent AND s.session_id = m.session_id
             WHERE m.sender = 'user' AND NOT m.sidechain AND {SHOWN} AND NOT s.archived
             ORDER BY m.at DESC NULLS LAST, m.id DESC"
        ))?;
        let rows = stmt.query_map([], |row| {
            Ok(StoredPrompt {
                agent: AgentId(row.get(0)?),
                session_id: row.get(1)?,
                project_id: row.get(2)?,
                text: row.get(3)?,
                at: row.get(4)?,
                record_id: format!("{}/{}", row.get::<_, i64>(5)?, row.get::<_, i64>(6)?),
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The latest decision for each sentence, including decisions under its earlier wording.
    pub fn prompt_choices(&self) -> Result<HashMap<String, PromptDecision>> {
        let mut stmt = self.conn.prepare(
            "SELECT sentence, choice, decided FROM settings.prompt_choice
             UNION ALL
             SELECT alias.corrected_key, choice.choice, choice.decided
             FROM idx.prompt_choice_alias alias
             JOIN settings.prompt_choice choice ON choice.sentence = alias.previous_key",
        )?;
        let rows = stmt.query_map([], |row| {
            let choice = match row.get::<_, String>(1)?.as_str() {
                "marked" => PromptChoice::Marked,
                "removed" => PromptChoice::Removed,
                _ => PromptChoice::Automatic,
            };
            Ok((row.get(0)?, PromptDecision { choice, decided: row.get(2)? }))
        })?;
        let mut choices = HashMap::<String, PromptDecision>::new();
        for row in rows {
            let (sentence, decision) = row?;
            let current = choices.entry(sentence).or_insert(decision);
            if decision.decided > current.decided {
                *current = decision;
            }
        }
        Ok(choices)
    }
}

impl Writer {
    /// Records `choice` for every one of `sentences` as one decision, later than any before, in
    /// one transaction.
    pub fn set_prompt_choice(&mut self, sentences: &[String], choice: PromptChoice) -> Result<()> {
        let tx = self.conn_mut().transaction()?;
        let decided: i64 =
            tx.query_row("SELECT coalesce(max(decided), 0) + 1 FROM settings.prompt_choice", [], |row| {
                row.get(0)
            })?;
        let choice = match choice {
            PromptChoice::Marked => "marked",
            PromptChoice::Removed => "removed",
            PromptChoice::Automatic => "automatic",
        };
        for sentence in sentences {
            tx.execute(
                "INSERT INTO settings.prompt_choice (sentence, choice, decided) VALUES (?1, ?2, ?3)
                 ON CONFLICT (sentence) DO UPDATE SET choice = ?2, decided = ?3",
                params![sentence, choice, decided],
            )?;
        }
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_decision_replaces_the_last_and_comes_after_every_other() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let both = ["a".to_owned(), "b".to_owned()];
        let decided = |writer: &Writer, sentence: &str| writer.reader().prompt_choices().unwrap()[sentence];
        writer.set_prompt_choice(&both, PromptChoice::Removed).unwrap();
        writer.set_prompt_choice(&both[..1], PromptChoice::Marked).unwrap();
        assert_eq!(decided(&writer, "a"), PromptDecision { choice: PromptChoice::Marked, decided: 2 });
        assert_eq!(decided(&writer, "b"), PromptDecision { choice: PromptChoice::Removed, decided: 1 });

        writer.set_prompt_choice(&both, PromptChoice::Automatic).unwrap();
        assert_eq!(decided(&writer, "b"), PromptDecision { choice: PromptChoice::Automatic, decided: 3 });
    }
}
