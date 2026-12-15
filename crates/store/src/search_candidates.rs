//! Other ways `catch search` could find conversations, which the retrieval evaluation
//! (fixtures/retrieval-eval) measures against [`Reader::find_conversations`] (ADR-0001 §9). Only
//! tests build them: the `retrieval-candidates` feature belongs in dev-dependencies
//! (`cargo xtask check`, candidate-deps).

use std::collections::HashSet;

use catch_domain::AgentId;

use crate::search::SHOWN;
use crate::{Reader, Result, fts};

/// What a candidate reads, matches, orders and lists. [`Reader::find_conversations`] does all
/// four; none of them is the search it replaced, [`Reader::search`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Candidate {
    /// Read the agent's replies in the main thread too, in one index with the user's prompts.
    pub replies: bool,
    /// Match text holding any term of the query, not only every term.
    pub any_term: bool,
    /// Order matches by FTS5's bm25 relevance, then newest first.
    pub relevance: bool,
    /// List each conversation once, where its first match is.
    pub per_conversation: bool,
}

/// A row a candidate lists.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CandidateRow {
    pub agent: AgentId,
    pub session_id: String,
    /// Some message the candidate reads in this conversation holds every term of the query.
    pub every_word: bool,
}

impl Reader {
    /// The rows `candidate` lists for `query`, one per match up to `limit` rows. Archived
    /// conversations and hidden projects stay out, as they do of search.
    pub fn candidate_search(
        &self,
        query: &str,
        candidate: Candidate,
        limit: usize,
    ) -> Result<Vec<CandidateRow>> {
        let terms = fts::match_terms(query);
        if terms.is_empty() {
            return Ok(Vec::new());
        }
        let fts = if candidate.replies { "message_fts" } else { "prompt_fts" };
        let whole = self.candidate_matches(fts, &terms.join(" AND "))?;
        let expression = terms.join(if candidate.any_term { " OR " } else { " AND " });
        let relevance = if candidate.relevance { "f.rank, " } else { "" };
        let mut stmt = self.conn.prepare(&format!(
            "SELECT m.agent, m.session_id
             FROM idx.{fts} f JOIN idx.message m ON m.id = f.rowid
             JOIN idx.visible_session s ON s.agent = m.agent AND s.session_id = m.session_id
             WHERE f.{fts} MATCH ?1 AND {SHOWN} AND NOT s.archived
             ORDER BY {relevance}m.at DESC NULLS LAST, m.id DESC"
        ))?;
        let mut rows = stmt.query([expression])?;
        let mut listed: Vec<CandidateRow> = Vec::new();
        while listed.len() < limit
            && let Some(row) = rows.next()?
        {
            let (agent, session_id): (String, String) = (row.get(0)?, row.get(1)?);
            let every_word = whole.contains(&(agent.clone(), session_id.clone()));
            let row = CandidateRow { agent: AgentId(agent), session_id, every_word };
            if !(candidate.per_conversation && listed.contains(&row)) {
                listed.push(row);
            }
        }
        Ok(listed)
    }

    /// The conversations with a message in `fts` matching `expression`.
    fn candidate_matches(&self, fts: &str, expression: &str) -> Result<HashSet<(String, String)>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT DISTINCT m.agent, m.session_id
             FROM idx.{fts} f JOIN idx.message m ON m.id = f.rowid WHERE f.{fts} MATCH ?1"
        ))?;
        let found = stmt
            .query_map([expression], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<HashSet<_>>>()?;
        Ok(found)
    }
}

#[cfg(test)]
mod tests {
    use catch_domain::{Event, FileRole, ParsedRecord};

    use super::Candidate;
    use crate::query::tests::{index, record};
    use crate::{FileKey, Writer};

    fn said(session: &str, at: i64, event: Event) -> ParsedRecord {
        ParsedRecord { session_id: Some(session.into()), ..record(at, event) }
    }

    fn prompt(text: &str) -> Event {
        Event::Prompt { text: text.into() }
    }

    const ALL: Candidate =
        Candidate { replies: true, any_term: true, relevance: true, per_conversation: true };

    #[test]
    fn prompt_baselines_ignore_child_eligibility_whole_matches_and_relevance() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        index(&mut writer, "/main.jsonl", FileRole::Main, &[said("s1", 10, prompt("alpha"))]);
        index(&mut writer, "/child.jsonl", FileRole::Sidechain, &[said("s1", 20, prompt("alpha beta"))]);
        let reader = writer.reader();
        for candidate in [Candidate::default(), Candidate { relevance: true, ..Default::default() }] {
            assert!(reader.candidate_search("beta", candidate, 10).unwrap().is_empty());
            let any = Candidate { any_term: true, ..candidate };
            let found = reader.candidate_search("alpha beta", any, 10).unwrap();
            assert_eq!(found.len(), 1);
            assert!(!found[0].every_word);
        }
        assert_eq!(reader.matching_sessions("beta").unwrap()[0].matches, 1);
        drop(writer);
        dir.close().unwrap();
    }

    #[test]
    fn every_candidate_lies_between_the_search_replaced_and_the_one_shipped() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        index(
            &mut writer,
            "/s1.jsonl",
            FileRole::Main,
            &[
                said("s1", 10, prompt("导出报表：导出 CSV，再导出 PDF")),
                said("s1", 11, Event::Reply { text: "报表里的时间没有转本地时区".into() }),
            ],
        );
        index(
            &mut writer,
            "/s2.jsonl",
            FileRole::Main,
            &[
                said("s2", 20, prompt("导出一份周报给我，顺便把格式、字体、页眉、页脚和目录都检查一遍")),
                said("s2", 21, prompt("帮我把这周的会议纪要整理好，按议题分节，最后再导出一次")),
            ],
        );
        let reader = writer.reader();
        let listed = |query: &str, candidate: Candidate, limit: usize| -> Vec<(String, bool)> {
            let found = reader.candidate_search(query, candidate, limit).unwrap();
            found.into_iter().map(|row| (row.session_id, row.every_word)).collect()
        };
        let sessions = |query: &str, candidate: Candidate, limit: usize| -> Vec<String> {
            listed(query, candidate, limit).into_iter().map(|(session, _)| session).collect()
        };
        for query in ["导出", "时区 导出", "CSV 周报", "发票"] {
            let shipped: Vec<(String, bool)> = reader
                .find_conversations(query, 10, str::to_owned)
                .unwrap()
                .into_iter()
                .map(|found| (found.hit.session.session_id, found.every_word))
                .collect();
            assert_eq!(listed(query, ALL, 10), shipped, "every change is catch search: {query}");
        }
        let previous = Candidate::default();
        let searched: Vec<String> =
            reader.search("导出", 10).unwrap().into_iter().map(|hit| hit.session.session_id).collect();
        assert_eq!(sessions("导出", previous, 10), searched, "none is the search it replaced");
        assert_eq!(sessions("导出", previous, 10), ["s2", "s2", "s1"]);
        assert_eq!(sessions("导出", previous, 2), ["s2", "s2"]);
        let per_conversation = Candidate { per_conversation: true, ..previous };
        assert_eq!(sessions("导出", per_conversation, 2), ["s2", "s1"]);
        let relevance = Candidate { relevance: true, ..previous };
        assert_eq!(sessions("导出", relevance, 1), ["s1"], "three matches in a short prompt rank first");
        assert!(sessions("时区", previous, 10).is_empty());
        let replies = Candidate { replies: true, ..previous };
        assert_eq!(sessions("时区", replies, 10), ["s1"]);
        assert!(sessions("CSV 周报", previous, 10).is_empty());
        let any_term = Candidate { any_term: true, ..previous };
        assert_eq!(listed("CSV 周报", any_term, 10), [("s2".into(), false), ("s1".into(), false)]);

        // An archived conversation stays out of every candidate, as it does of search.
        writer.set_archived(FileKey { agent: "claude-code", path: "/s1.jsonl" }, true).unwrap();
        assert!(writer.reader().candidate_search("时区", replies, 10).unwrap().is_empty());
    }
}
