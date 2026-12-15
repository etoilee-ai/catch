//! SQL shared with query-plan regression checks; tests explain the statements used by readers.

use crate::query::SESSION_COLUMNS;

pub(crate) const SESSION_ORDER: &str = "s.updated_at DESC NULLS LAST, s.session_id";

/// Keep optional filters out of OR expressions so SQLite can seek existing project/agent indexes.
///
/// The total and the order need every matching session, so the page is chosen over their keys
/// alone; texts and per-session counts are read only for the page. Sorting whole rows instead
/// spills every matching session's texts to SQLite temp files on each read.
pub(crate) fn sessions(project_id: Option<&str>, agent: Option<&str>) -> String {
    let project = match project_id {
        None => {
            "NOT EXISTS (SELECT 1 FROM settings.project_edit e WHERE e.project_id = s.project_id AND e.hidden)"
        }
        Some("") => "(s.project_id IS NULL OR s.project_id = ?1)",
        Some(_) => "s.project_id = ?1",
    };
    let agent = if agent.is_some() { "s.agent = ?2" } else { "1" };
    format!(
        "WITH page AS MATERIALIZED (
           SELECT s.agent, s.session_id, count(*) OVER () AS total FROM idx.visible_session s
           WHERE {project} AND {agent} AND (?3 OR NOT s.archived)
           ORDER BY {SESSION_ORDER} LIMIT ?4)
         SELECT {SESSION_COLUMNS}, page.total
         FROM page JOIN idx.session s ON s.agent = page.agent AND s.session_id = page.session_id
         ORDER BY {SESSION_ORDER}"
    )
}

pub(crate) const RECENT_TURNS: &str = "WITH first_prompt AS (
               SELECT u.file_id, u.seq FROM idx.message u
               WHERE u.agent = ?1 AND u.session_id = ?2 AND u.sidechain = 0 AND u.sender = 'user'
               ORDER BY u.file_id DESC, u.seq DESC LIMIT 1 OFFSET ?3 - 1)
             SELECT m.sender, m.text, m.at FROM idx.message m
             WHERE m.agent = ?1 AND m.session_id = ?2 AND m.sidechain = 0
               AND (NOT EXISTS (SELECT 1 FROM first_prompt)
                    OR (m.file_id, m.seq) >= (SELECT file_id, seq FROM first_prompt))
             ORDER BY m.file_id, m.seq";
