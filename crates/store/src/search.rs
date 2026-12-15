//! Search the user's words using full-text search, and match conversation titles, file names
//! and project names as text, ignoring case (FR-12).

use std::collections::BTreeMap;

use catch_domain::{
    AgentId, ConversationMatches, Millis, ProjectHit, PromptPreview, SearchHit, SearchPrompt,
};
use rusqlite::params;

use crate::query::{SESSION_COLUMN_COUNT, SESSION_COLUMNS, session, session_sql};
use crate::{Reader, Result, fts};

/// Sessions of projects the user hid stay out of search as they stay out of lists.
pub(crate) const SHOWN: &str =
    "NOT EXISTS (SELECT 1 FROM settings.project_edit e WHERE e.project_id = s.project_id AND e.hidden)";

/// Which projects a name search reads: those the user sees, or those they hid, which search leaves
/// out and only counts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Listing {
    Shown,
    Hidden,
}

/// A file at its latest write, with the information needed to classify and open a search hit.
#[derive(Debug)]
pub struct SearchFile {
    pub source: catch_domain::ArtifactSource,
    pub path: String,
    pub agent: AgentId,
    pub session_id: String,
    pub project_id: String,
    pub cwd: Option<String>,
    pub at: Option<Millis>,
    pub hidden: bool,
}

/// The same case-insensitive name matching for file names, document titles and project names.
pub struct NameQuery(Vec<String>);

impl NameQuery {
    pub fn new(query: &str) -> Option<Self> {
        let terms = fts::name_terms(query);
        (!terms.is_empty()).then_some(Self(terms))
    }

    pub fn highlights(&self, name: &str) -> Option<Vec<(u32, u32)>> {
        fts::name_highlights(name, &self.0)
    }
}

pub(crate) fn search_sql() -> String {
    format!(
        "SELECT {SESSION_COLUMNS}, m.text, m.at, m.file_id, m.seq
             FROM idx.prompt_fts f JOIN idx.message m ON m.id = f.rowid
             JOIN idx.visible_session s ON s.agent = m.agent AND s.session_id = m.session_id
             WHERE f.prompt_fts MATCH ?1 AND NOT m.sidechain AND {SHOWN} AND NOT s.archived
             ORDER BY m.at DESC NULLS LAST, m.id DESC LIMIT ?2"
    )
}

impl Reader {
    /// The user's prompts matching every term of `query`, most recent first. Conversations the
    /// user archived stay out, as they do of lists; the files they wrote do not.
    pub fn search(&self, query: &str, limit: u32) -> Result<Vec<SearchHit>> {
        let Some(expression) = fts::match_expression(query) else {
            return Ok(Vec::new());
        };
        let mut stmt = self.conn.prepare(&search_sql())?;
        let rows = stmt
            .query_map(params![expression, limit], |row| {
                Ok((
                    session(row)?,
                    row.get::<_, String>(SESSION_COLUMN_COUNT)?,
                    row.get(SESSION_COLUMN_COUNT + 1)?,
                    format!(
                        "{}/{}",
                        row.get::<_, i64>(SESSION_COLUMN_COUNT + 2)?,
                        row.get::<_, i64>(SESSION_COLUMN_COUNT + 3)?
                    ),
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let texts: Vec<&str> = rows.iter().map(|(_, text, _, _)| text.as_str()).collect();
        let excerpts = fts::excerpts(&self.conn, &texts, &expression)?;
        Ok(rows
            .into_iter()
            .zip(excerpts)
            .map(|((session, text, at, record_id), (snippet, highlights))| SearchHit {
                session,
                snippet,
                highlights,
                at,
                source: Some(SearchPrompt { record_id, text, branch: None }),
            })
            .collect())
    }

    /// How many of the user's prompts matching every term of `query` `search` leaves out because
    /// their conversation is archived or its project hidden.
    pub fn left_out_prompts(&self, query: &str) -> Result<u32> {
        let Some(expression) = fts::match_expression(query) else {
            return Ok(0);
        };
        Ok(self.conn.query_row(
            &format!(
                "SELECT count(*)
                 FROM idx.prompt_fts f JOIN idx.message m ON m.id = f.rowid
                 JOIN idx.visible_session s ON s.agent = m.agent AND s.session_id = m.session_id
                 WHERE f.prompt_fts MATCH ?1 AND NOT m.sidechain AND NOT ({SHOWN} AND NOT s.archived)"
            ),
            [expression],
            |row| row.get(0),
        )?)
    }

    /// Conversations matching by title or recorded input, most recently active first. The project
    /// list counts main and child inputs, including matches beyond global search's limit.
    pub fn matching_sessions(&self, query: &str) -> Result<Vec<ConversationMatches>> {
        let Some(names) = NameQuery::new(query) else {
            return Ok(Vec::new());
        };
        let mut by_session = BTreeMap::new();
        if let Some(expression) = fts::match_expression(query) {
            for hit in self.prompt_matching_sessions(&expression, None)? {
                by_session.insert((hit.session.agent.clone(), hit.session.session_id.clone()), hit);
            }
        }
        for hit in self.search_titles(&names, usize::MAX)?.0 {
            let key = (hit.session.agent.clone(), hit.session.session_id.clone());
            by_session
                .entry(key)
                .and_modify(|found| found.title_highlights.clone_from(&hit.highlights))
                .or_insert(ConversationMatches {
                    session: hit.session,
                    matches: 0,
                    title_highlights: hit.highlights,
                    preview: None,
                    source: None,
                });
        }
        let mut found: Vec<_> = by_session.into_values().collect();
        found.sort_by_key(|hit| std::cmp::Reverse(hit.session.updated_at));
        Ok(found)
    }

    /// Which visible sessions have indexed child inputs matching the query, without archive reads.
    pub fn matching_child_sessions(&self, query: &str) -> Result<Vec<(AgentId, String)>> {
        let Some(expression) = fts::match_expression(query) else { return Ok(Vec::new()) };
        let mut stmt = self.conn.prepare(&format!(
            "SELECT DISTINCT m.agent, m.session_id
             FROM idx.child_prompt_fts f JOIN idx.message m ON m.id = f.rowid
             JOIN idx.visible_session s ON s.agent = m.agent AND s.session_id = m.session_id
             WHERE f.child_prompt_fts MATCH ?1 AND {SHOWN} AND NOT s.archived"
        ))?;
        let rows = stmt.query_map([expression], |row| Ok((AgentId(row.get(0)?), row.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Count and locate inputs only in files whose history scope the caller verified.
    pub fn matching_prompt_sessions_in_files(
        &self,
        query: &str,
        files: &[i64],
    ) -> Result<Vec<ConversationMatches>> {
        let Some(expression) = fts::match_expression(query) else { return Ok(Vec::new()) };
        self.prompt_matching_sessions(&expression, Some(files))
    }

    fn prompt_matching_sessions(
        &self,
        expression: &str,
        files: Option<&[i64]>,
    ) -> Result<Vec<ConversationMatches>> {
        let files = files.map(|files| serde_json::json!(files).to_string());
        let mut stmt = self.conn.prepare(&format!(
            "WITH matching AS (
                 SELECT m.* FROM idx.prompt_fts f JOIN idx.message m ON m.id = f.rowid
                 WHERE f.prompt_fts MATCH ?1
                 UNION ALL
                 SELECT m.* FROM idx.child_prompt_fts f JOIN idx.message m ON m.id = f.rowid
                 WHERE f.child_prompt_fts MATCH ?1
             ), hits AS (
                 SELECT m.*,
                        count(*) OVER (PARTITION BY m.agent, m.session_id) AS matches,
                        row_number() OVER (PARTITION BY m.agent, m.session_id
                                           ORDER BY m.at DESC NULLS LAST, m.id DESC) AS position
                 FROM matching m
                 WHERE ?2 IS NULL OR m.file_id IN (SELECT value FROM json_each(?2))
             )
             SELECT {SESSION_COLUMNS}, m.matches, m.file_id, m.seq, m.text, m.at
             FROM hits m
             JOIN idx.visible_session s ON s.agent = m.agent AND s.session_id = m.session_id
             WHERE m.position = 1 AND {SHOWN} AND NOT s.archived"
        ))?;
        let mut found = stmt
            .query_map(params![expression, files], |row| {
                Ok((
                    ConversationMatches {
                        preview: None,
                        session: session(row)?,
                        matches: row.get(SESSION_COLUMN_COUNT)?,
                        title_highlights: Vec::new(),
                        source: Some(SearchPrompt {
                            record_id: format!(
                                "{}/{}",
                                row.get::<_, i64>(SESSION_COLUMN_COUNT + 1)?,
                                row.get::<_, i64>(SESSION_COLUMN_COUNT + 2)?
                            ),
                            text: row.get(SESSION_COLUMN_COUNT + 3)?,
                            branch: None,
                        }),
                    },
                    row.get::<_, Option<Millis>>(SESSION_COLUMN_COUNT + 4)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        // Prepare only a batch at a time. A project search can cover every session.
        for batch in found.chunks_mut(50) {
            let texts: Vec<_> = batch
                .iter()
                .filter_map(|(hit, _)| hit.source.as_ref().map(|input| input.text.as_str()))
                .collect();
            let previews = fts::prompt_excerpts(&self.conn, &texts, expression, fts::ExcerptLayout::Card)?;
            for ((hit, at), (snippet, highlights)) in batch.iter_mut().zip(previews) {
                hit.preview = Some(PromptPreview { snippet, highlights, at: *at });
            }
        }
        Ok(found.into_iter().map(|(hit, _)| hit).collect())
    }

    /// Titles that match, most recently active first, and the count hidden or archived.
    pub fn search_titles(&self, query: &NameQuery, limit: usize) -> Result<(Vec<SearchHit>, u32)> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT s.agent, s.session_id, s.source_title, NOT ({SHOWN} AND NOT s.archived)
             FROM idx.visible_session s WHERE s.source_title IS NOT NULL
             ORDER BY s.updated_at DESC NULLS LAST, s.agent, s.session_id"
        ))?;
        let mut rows = stmt.query([])?;
        let mut summaries = self.conn.prepare(&session_sql())?;
        let mut found = Vec::new();
        let mut left_out = 0u32;
        while let Some(row) = rows.next()? {
            let title: String = row.get(2)?;
            let Some(highlights) = query.highlights(&title) else { continue };
            if row.get::<_, bool>(3)? {
                left_out = left_out.saturating_add(1);
            } else if found.len() < limit {
                // Only accepted hits need the summary's file and image lookups.
                let agent: String = row.get(0)?;
                let id: String = row.get(1)?;
                let session = summaries.query_row(params![agent, id], session)?;
                found.push(SearchHit {
                    at: session.updated_at,
                    session,
                    snippet: title,
                    highlights,
                    source: None,
                });
            }
        }
        Ok((found, left_out))
    }

    /// Latest writes in both visible and hidden projects, newest first. Searching only needs the
    /// file's location, not the preceding prompt that the artifacts list looks up.
    pub fn searchable_files(&self) -> Result<Vec<SearchFile>> {
        let mut stmt = self.conn.prepare(&format!(
            "{files} SELECT w.path, w.agent, w.session_id, coalesce(s.project_id, ''), s.cwd, w.at, NOT {SHOWN}, w.inferred
             FROM artifact_file w
             JOIN idx.visible_session s ON s.agent = w.agent AND s.session_id = w.session_id
             ORDER BY w.at DESC NULLS LAST, w.path", files = crate::documents::artifact_files()
        ))?;
        let rows = stmt.query_map([], |row| {
            Ok(SearchFile {
                source: if row.get::<_, bool>(7)? {
                    catch_domain::ArtifactSource::SessionWindow
                } else {
                    catch_domain::ArtifactSource::AgentWrite
                },
                path: row.get(0)?,
                agent: AgentId(row.get(1)?),
                session_id: row.get(2)?,
                project_id: row.get(3)?,
                cwd: row.get(4)?,
                at: row.get(5)?,
                hidden: row.get(6)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The projects of `listing`, as `Reader::projects` or `Reader::hidden_projects` lists them,
    /// whose name holds every term of `query`.
    pub fn projects_named(&self, query: &str, listing: Listing) -> Result<Vec<ProjectHit>> {
        let Some(query) = NameQuery::new(query) else {
            return Ok(Vec::new());
        };
        let projects = match listing {
            Listing::Shown => self.projects()?,
            Listing::Hidden => self.hidden_projects()?,
        };
        Ok(projects
            .into_iter()
            .filter_map(|project| {
                let highlights = query.highlights(&project.name)?;
                Some(ProjectHit { project, highlights })
            })
            .collect())
    }
}

#[cfg(test)]
mod tests;
