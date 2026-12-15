//! `catch search`: the conversations whose main-thread prompts and replies match any word of a
//! query, best match first, each listed once (ADR-0001 §9). The retrieval evaluation
//! (fixtures/retrieval-eval) chose this over searching the user's prompts for every word.

use std::collections::HashSet;

use catch_domain::{SearchHit, Sender};
use rusqlite::params;

use crate::query::{session, session_sql};
use crate::search::SHOWN;
use crate::{Reader, Result, fts};

/// Who wrote the message a conversation is listed by.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Said {
    /// The user's prompt.
    Prompt,
    /// The agent's reply.
    Reply,
}

/// A conversation [`Reader::find_conversations`] lists, by its best-matching message.
#[derive(Debug)]
pub struct ConversationHit {
    /// The conversation, and the excerpt and time of its best-matching message.
    pub hit: SearchHit,
    pub said: Said,
    /// The best-matching message's number in the conversation, as
    /// [`Reader::main_thread_messages`] numbers them, so the whole message can be read.
    pub message: u32,
    /// Some main-thread message of the conversation holds every word of the query. When none
    /// does, the conversation matches only part of the query, which a reader must be told: a
    /// question nothing answers still finds conversations that share a word with it.
    pub every_word: bool,
}

/// Every main-thread message matching `?1`, best first. Texts are read only for the messages kept:
/// a word common in replies can match most messages, whose texts a sort would carry.
pub(crate) fn best_messages_sql() -> String {
    format!(
        "SELECT m.id, m.agent, m.session_id
         FROM idx.message_fts f JOIN idx.message m ON m.id = f.rowid
         JOIN idx.visible_session s ON s.agent = m.agent AND s.session_id = m.session_id
         WHERE f.message_fts MATCH ?1 AND {SHOWN} AND NOT s.archived
         ORDER BY f.rank, m.at DESC NULLS LAST, m.id DESC"
    )
}

/// A message kept for a search, with its number in its conversation: how many of the
/// conversation's main-thread messages come up to it in [`MAIN_THREAD`]'s order.
pub(crate) const BEST_MESSAGE: &str = "SELECT m.sender, m.at, m.text,
       (SELECT count(*) FROM idx.message n
        WHERE n.agent = m.agent AND n.session_id = m.session_id AND n.sidechain = 0
          AND (n.file_id, n.seq) <= (m.file_id, m.seq))
     FROM idx.message m WHERE m.id = ?1";

/// A conversation's main-thread messages in the order they were recorded.
pub(crate) const MAIN_THREAD: &str = "SELECT m.sender, m.text, m.at, m.reply_stage FROM idx.message m
     WHERE m.agent = ?1 AND m.session_id = ?2 AND m.sidechain = 0 ORDER BY m.file_id, m.seq";

impl Reader {
    /// Up to `limit` conversations whose main-thread prompts and replies hold any word of `query`,
    /// ordered by their best message's bm25 relevance, then newest first. Conversations the user
    /// archived and projects they hid stay out, as they do of lists. `rewrite` turns each listed
    /// message into the text shown, whole, before its excerpt is taken: the CLI masks secrets
    /// there, since a cut through a secret leaves a part no pattern recognises.
    pub fn find_conversations(
        &self,
        query: &str,
        limit: u32,
        rewrite: impl FnMut(&str) -> String,
    ) -> Result<Vec<ConversationHit>> {
        let terms = fts::match_terms(query);
        if terms.is_empty() {
            return Ok(Vec::new());
        }
        let any = terms.join(" OR ");
        let best = self.best_messages(&any, limit)?;
        // Every message a query of one word finds holds all of it.
        let whole =
            if terms.len() > 1 { Some(self.matching_every_word(&terms.join(" AND "))?) } else { None };
        let shown: Vec<String> = best.iter().map(|message| message.text.as_str()).map(rewrite).collect();
        let texts: Vec<&str> = shown.iter().map(String::as_str).collect();
        let excerpts = fts::excerpts(&self.conn, &texts, &any)?;
        let mut summary = self.conn.prepare(&session_sql())?;
        let mut found = Vec::with_capacity(best.len());
        for (message, (snippet, highlights)) in best.iter().zip(excerpts) {
            let key = (message.agent.clone(), message.session_id.clone());
            found.push(ConversationHit {
                hit: SearchHit {
                    session: summary.query_row(params![message.agent, message.session_id], session)?,
                    snippet,
                    highlights,
                    at: message.at,
                    source: None,
                },
                said: if message.sender == "user" { Said::Prompt } else { Said::Reply },
                message: message.number,
                every_word: whole.as_ref().is_none_or(|whole| whole.contains(&key)),
            });
        }
        Ok(found)
    }

    /// A conversation's main-thread messages in order, the user's prompts and the agent's replies
    /// whole, the first numbered 1: the numbers [`ConversationHit::message`] gives. Sub-agents'
    /// threads are left out, as they are of the search.
    pub fn main_thread_messages(&self, agent: &str, session_id: &str) -> Result<Vec<catch_domain::Message>> {
        Ok(self.markdown_messages(agent, session_id)?.into_iter().map(|(message, _)| message).collect())
    }

    /// Same order as search, including explicit stage metadata for the Markdown projection.
    pub fn markdown_messages(
        &self,
        agent: &str,
        session_id: &str,
    ) -> Result<Vec<(catch_domain::Message, Option<catch_domain::ChatReplyStage>)>> {
        let mut stmt = self.conn.prepare(MAIN_THREAD)?;
        let rows = stmt.query_map(params![agent, session_id], |row| {
            let sender: String = row.get(0)?;
            let stage = match row.get::<_, Option<String>>(3)?.as_deref() {
                Some("final") => Some(catch_domain::ChatReplyStage::Final),
                Some("interim") => Some(catch_domain::ChatReplyStage::Interim),
                _ => None,
            };
            Ok((
                catch_domain::Message {
                    sender: if sender == "user" { Sender::User } else { Sender::Agent },
                    text: row.get(1)?,
                    at: row.get(2)?,
                },
                stage,
            ))
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// How many conversations [`Reader::find_conversations`] leaves out of what it would list for
    /// `query`, because the user archived them or hid their project: a reader who finds nothing
    /// must not conclude it was never discussed (ADR-0015 §5).
    pub fn left_out_conversations(&self, query: &str) -> Result<u32> {
        let terms = fts::match_terms(query);
        if terms.is_empty() {
            return Ok(0);
        }
        Ok(self.conn.query_row(
            &format!(
                "SELECT count(*) FROM (
                   SELECT DISTINCT m.agent, m.session_id
                   FROM idx.message_fts f JOIN idx.message m ON m.id = f.rowid
                   JOIN idx.visible_session s ON s.agent = m.agent AND s.session_id = m.session_id
                   WHERE f.message_fts MATCH ?1 AND NOT ({SHOWN} AND NOT s.archived))"
            ),
            [terms.join(" OR ")],
            |row| row.get(0),
        )?)
    }

    /// Each conversation's best message matching `expression`, best first, up to `limit`.
    fn best_messages(&self, expression: &str, limit: u32) -> Result<Vec<Message>> {
        let mut stmt = self.conn.prepare(&best_messages_sql())?;
        let mut rows = stmt.query([expression])?;
        let mut message = self.conn.prepare(BEST_MESSAGE)?;
        let mut listed = HashSet::new();
        let mut best = Vec::new();
        while best.len() < usize::try_from(limit).unwrap_or(usize::MAX)
            && let Some(row) = rows.next()?
        {
            let (agent, session_id): (String, String) = (row.get(1)?, row.get(2)?);
            if listed.insert((agent.clone(), session_id.clone())) {
                let (sender, at, text, number) = message.query_row([row.get::<_, i64>(0)?], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
                })?;
                best.push(Message { agent, session_id, sender, at, text, number });
            }
        }
        Ok(best)
    }

    /// The conversations with a main-thread message matching `expression`, every word of a query.
    fn matching_every_word(&self, expression: &str) -> Result<HashSet<(String, String)>> {
        let mut stmt = self.conn.prepare(
            "SELECT DISTINCT m.agent, m.session_id
             FROM idx.message_fts f JOIN idx.message m ON m.id = f.rowid
             WHERE f.message_fts MATCH ?1",
        )?;
        let found = stmt
            .query_map([expression], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<HashSet<_>>>()?;
        Ok(found)
    }
}

struct Message {
    agent: String,
    session_id: String,
    sender: String,
    at: Option<i64>,
    text: String,
    number: u32,
}

#[cfg(test)]
mod tests {
    use catch_domain::{Event, FileRole, ParsedRecord, ProjectAssignment, ProjectEdit};

    use super::Said;
    use crate::query::tests::{index, record};
    use crate::{FileKey, Reader, Writer};

    fn said(session: &str, at: i64, event: Event) -> ParsedRecord {
        ParsedRecord { session_id: Some(session.into()), ..record(at, event) }
    }

    fn prompt(text: &str) -> Event {
        Event::Prompt { text: text.into() }
    }

    fn reply(text: &str) -> Event {
        Event::Reply { text: text.into() }
    }

    /// Each conversation listed, as (session, who said its best message, every word, snippet).
    fn found(reader: &Reader, query: &str, limit: u32) -> Vec<(String, Said, bool, String)> {
        let hits = reader.find_conversations(query, limit, str::to_owned).unwrap();
        hits.into_iter().map(|c| (c.hit.session.session_id, c.said, c.every_word, c.hit.snippet)).collect()
    }

    #[test]
    fn conversations_are_found_by_any_word_in_prompts_and_replies_best_match_first() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        index(
            &mut writer,
            "/s1.jsonl",
            FileRole::Main,
            &[
                said("s1", 10, prompt("报表的时间不对")),
                said("s1", 11, reply("报表里的时间没有转本地时区，导出前先转换")),
            ],
        );
        index(
            &mut writer,
            "/s2.jsonl",
            FileRole::Main,
            &[
                said("s2", 20, prompt("导出一份周报给我，顺便把格式、字体、页眉、页脚和目录都检查一遍")),
                said("s2", 21, prompt("再导出一次")),
            ],
        );
        // What a sub-agent was told or said is not the conversation's.
        index(
            &mut writer,
            "/s1-agent.jsonl",
            FileRole::Sidechain,
            &[said("s1", 12, reply("时区 导出 周报"))],
        );
        let reader = writer.reader();

        assert_eq!(
            found(reader, "时区", 10),
            [("s1".into(), Said::Reply, true, "报表里的时间没有转本地时区，导出前先转换".into())]
        );
        // Each conversation once, at its best message: the short prompt outranks the long one.
        let exported = found(reader, "导出", 10);
        assert_eq!(exported.iter().map(|(s, ..)| s.as_str()).collect::<Vec<_>>(), ["s2", "s1"]);
        assert_eq!(exported[0].3, "再导出一次");
        assert_eq!(found(reader, "导出", 1).len(), 1);
        // Any word finds a conversation, which says whether one message holds them all.
        let both = found(reader, "时区 导出", 10);
        assert_eq!(
            both.iter().map(|(s, said, whole, _)| (s.as_str(), *said, *whole)).collect::<Vec<_>>(),
            [("s1", Said::Reply, true), ("s2", Said::Prompt, false)]
        );
        let apart = found(reader, "时间 周报", 10);
        assert!(apart.iter().all(|(_, _, whole, _)| !whole), "no one message holds both: {apart:?}");
        assert!(found(reader, "发票", 10).is_empty());
        assert!(found(reader, "  ", 10).is_empty());
    }

    #[test]
    fn a_hit_names_the_whole_message_it_was_cut_from_by_its_number() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let reason =
            format!("{} so the export keeps the user's timezone", "We checked every report. ".repeat(20));
        index(
            &mut writer,
            "/s1.jsonl",
            FileRole::Main,
            &[said("s1", 10, prompt("plan the export")), said("s1", 11, reply("a first plan"))],
        );
        index(
            &mut writer,
            "/s1-agent.jsonl",
            FileRole::Sidechain,
            &[said("s1", 12, reply("timezone notes"))],
        );
        // The conversation went on in a second file, after the first one's messages.
        index(
            &mut writer,
            "/s1-more.jsonl",
            FileRole::Main,
            &[said("s1", 13, prompt("why this way?")), said("s1", 14, reply(&reason))],
        );
        let reader = writer.reader();

        let messages = reader.main_thread_messages("claude-code", "s1").unwrap();
        let texts: Vec<&str> = messages.iter().map(|message| message.text.as_str()).collect();
        assert_eq!(texts, ["plan the export", "a first plan", "why this way?", reason.as_str()]);
        let hits = reader.find_conversations("timezone", 10, str::to_owned).unwrap();
        assert!(hits[0].hit.snippet.chars().count() < reason.chars().count(), "the snippet is cut");
        assert_eq!(hits[0].message, 4);
        assert!(reader.main_thread_messages("claude-code", "s2").unwrap().is_empty());
    }

    #[test]
    fn archived_conversations_and_hidden_projects_stay_out_and_are_counted() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        index(
            &mut writer,
            "/s1.jsonl",
            FileRole::Main,
            &[said("s1", 10, prompt("run the migration")), said("s1", 11, reply("the migration is done"))],
        );
        let left_out = |writer: &Writer, query: &str| writer.reader().left_out_conversations(query).unwrap();
        assert_eq!(left_out(&writer, "migration"), 0);
        let file = FileKey { agent: "claude-code", path: "/s1.jsonl" };
        writer.set_archived(file, true).unwrap();
        assert!(found(writer.reader(), "migration", 10).is_empty());
        // Once per conversation, by any word, as search would have listed it.
        assert_eq!(left_out(&writer, "migration"), 1);
        assert_eq!(left_out(&writer, "rollback migration"), 1);
        assert_eq!(left_out(&writer, "rollback"), 0);
        assert_eq!(left_out(&writer, "  "), 0);
        writer.set_archived(file, false).unwrap();
        assert_eq!(found(writer.reader(), "migration", 10).len(), 1);

        let app = ProjectAssignment::Project { root: "/work/app".into() };
        writer.set_projects(&[("claude-code".into(), "s1".into(), app)]).unwrap();
        writer.edit_project("/work/app", &ProjectEdit { hidden: true, ..ProjectEdit::default() }).unwrap();
        assert!(found(writer.reader(), "migration", 10).is_empty());
        assert_eq!(left_out(&writer, "migration"), 1);
    }

    #[test]
    fn a_conversation_indexed_again_is_found_by_its_new_words_only() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let key = FileKey { agent: "claude-code", path: "/s1.jsonl" };
        index(&mut writer, key.path, FileRole::Main, &[said("s1", 10, reply("first draft of the plan"))]);
        // The agent rewrote the file, so it is indexed from its new version alone.
        writer.replace(key, FileRole::Main, &crate::query::tests::cursor(), &["{}".into()], 1).unwrap();
        let work = writer.reader().pending_index_work().unwrap();
        assert!(work[0].reset);
        writer.apply_index(&work[0], &[(0, said("s1", 20, reply("final plan")))], 1).unwrap();
        let reader = writer.reader();
        assert!(found(reader, "draft", 10).is_empty());
        assert_eq!(found(reader, "plan", 10)[0].3, "final plan");
    }
}
