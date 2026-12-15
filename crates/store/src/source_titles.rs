//! Names stored separately from conversation records. Archive commits precede index projection;
//! reconciliation also runs when the original source is unavailable.
use std::collections::BTreeMap;

use catch_domain::SourceSessionTitle;
use rusqlite::params;

use crate::{Result, Writer, purge};

impl Writer {
    /// Saves names only for known conversations with main files. A title alone establishes
    /// neither a conversation nor its directory, so unknown and excluded sessions are refused.
    pub fn archive_session_titles(&mut self, agent: &str, titles: &[SourceSessionTitle]) -> Result<()> {
        if titles.is_empty() {
            return Ok(());
        }
        let tx = self.conn_mut().transaction()?;
        let known: BTreeMap<String, Option<String>> = {
            let mut stmt = tx.prepare(
                "SELECT s.session_id, t.text FROM idx.session s
                 LEFT JOIN source_session_title t ON t.agent = s.agent AND t.session_id = s.session_id
                 WHERE s.agent = ?1 AND EXISTS (
                   SELECT 1 FROM idx.file_progress p JOIN source_file f ON f.id = p.file_id
                   WHERE f.agent = s.agent AND p.session_id = s.session_id
                     AND f.role = 'main' AND f.excluded_by IS NULL)",
            )?;
            stmt.query_map([agent], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<_>>()?
        };
        for title in titles {
            let Some(previous) = known.get(&title.session_id) else { continue };
            if title.text.trim().is_empty()
                || previous.as_deref() == Some(&title.text)
                || purge::exclusion(&tx, agent, Some(&title.session_id), None)?.is_some()
            {
                continue;
            }
            tx.execute(
                "INSERT INTO source_session_title (agent, session_id, text) VALUES (?1, ?2, ?3)
                 ON CONFLICT (agent, session_id) DO UPDATE SET text = excluded.text",
                params![agent, title.session_id, title.text],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Repairs a projection interrupted after the archive commit, without recording a write
    /// for an unchanged name or changing conversation activity and counters.
    pub fn project_session_titles(&mut self) -> Result<()> {
        self.conn().execute(
            "UPDATE idx.session AS s SET source_title = t.text
             FROM source_session_title t
             WHERE t.agent = s.agent AND t.session_id = s.session_id AND s.source_title IS NOT t.text",
            [],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests;
