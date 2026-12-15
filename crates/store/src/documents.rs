//! Durable filesystem observations, kept separate from agent write events and their counters.
use std::collections::HashMap;
use std::path::PathBuf;

use catch_domain::{AgentId, Millis, WrittenFile};
use rusqlite::params;

use crate::search::SHOWN;
use crate::{Reader, Result, Writer};

#[derive(Debug, Clone)]
pub struct DocumentSession {
    pub agent: String,
    pub session_id: String,
    pub cwd: String,
    pub first: Millis,
    pub last: Millis,
}

pub const DOCUMENT_WINDOW_MARGIN: Millis = 2_000;

const RECORD_WINDOWS: &str = "SELECT s.agent, s.session_id, s.cwd,
    min(p.first_record_at) AS first, max(p.last_record_at) AS last
    FROM idx.visible_session s JOIN source_file f ON f.agent = s.agent
    JOIN idx.file_progress p ON p.file_id = f.id AND p.session_id = s.session_id
    WHERE s.cwd IS NOT NULL AND f.role = 'main' AND f.excluded_by IS NULL
      AND p.version = f.version
      AND NOT EXISTS (SELECT 1 FROM excluded_session e
        WHERE e.agent = s.agent AND e.session_id = s.session_id)
    GROUP BY s.agent, s.session_id HAVING min(p.first_record_at) IS NOT NULL";

/// The latest direct attribution survives while its session still covers the file time. Otherwise the
/// newest evidence wins; inferred ties use the closest session end and stable session identity.
pub(crate) fn artifact_files() -> String {
    format!(
        "WITH record_windows AS ({RECORD_WINDOWS}), direct_writes AS (
    SELECT w.path, w.agent, w.session_id, w.at, 0 AS inferred,
      w.file_id, w.seq, 0 AS distance
    FROM (SELECT DISTINCT path FROM idx.file_write) p JOIN idx.file_write w
      ON w.rowid = (SELECT l.rowid FROM idx.file_write l WHERE l.path = p.path
        ORDER BY l.at DESC NULLS LAST, l.file_id DESC, l.seq DESC LIMIT 1)
), candidates AS (
    SELECT * FROM direct_writes
    UNION ALL
    SELECT d.path, d.agent, d.session_id, d.at, 1, 0, 0,
      abs(d.at - s.last)
    FROM discovered_document d JOIN record_windows s
      ON s.agent = d.agent AND s.session_id = d.session_id AND s.cwd = d.cwd
      AND d.at BETWEEN s.first - {DOCUMENT_WINDOW_MARGIN} AND s.last + {DOCUMENT_WINDOW_MARGIN}
    WHERE NOT EXISTS (SELECT 1 FROM direct_writes w JOIN record_windows ws
      ON ws.agent = w.agent AND ws.session_id = w.session_id
      WHERE w.path = d.path AND d.at BETWEEN ws.first - {DOCUMENT_WINDOW_MARGIN} AND ws.last + {DOCUMENT_WINDOW_MARGIN})
), ranked AS (
    SELECT *, row_number() OVER (PARTITION BY path ORDER BY at DESC NULLS LAST, inferred,
      file_id DESC, seq DESC, distance, agent, session_id) AS rank FROM candidates
), artifact_file AS (SELECT * FROM ranked WHERE rank = 1)"
    )
}

impl Reader {
    /// Files at their last direct write or inferred session association, newest first. Restrict
    /// to `project_id` when given (`""` for unclassified), otherwise leave hidden projects out.
    pub fn written_files(&self, project_id: Option<&str>) -> Result<Vec<WrittenFile>> {
        let mut stmt = self.conn.prepare(&format!(
            "{files} SELECT w.path, w.agent, w.session_id, coalesce(s.project_id, ''), s.cwd, w.at,
               w.inferred = 0 AND EXISTS (SELECT 1 FROM idx.file_write c WHERE c.path = w.path AND c.action = 'created'),
               CASE WHEN w.inferred = 0 THEN ({prompt}) END, w.inferred
             FROM artifact_file w
             JOIN idx.visible_session s ON s.agent = w.agent AND s.session_id = w.session_id
             WHERE (?1 IS NULL AND {SHOWN} OR coalesce(s.project_id, '') = ?1)
             ORDER BY w.at DESC NULLS LAST, w.path",
            files = crate::documents::artifact_files(),
            prompt = crate::file_history::PROMPT_BEFORE_WRITE
        ))?;
        let rows = stmt.query_map(params![project_id], |row| {
            Ok(WrittenFile {
                source: if row.get::<_, bool>(8)? {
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
                created: row.get(6)?,
                prompt: row.get(7)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Main-record windows only: a sidechain must not stretch another conversation's scan.
    pub fn document_sessions(&self) -> Result<Vec<DocumentSession>> {
        let mut stmt =
            self.conn.prepare(&format!("{RECORD_WINDOWS} ORDER BY s.cwd, s.agent, s.session_id"))?;
        Ok(stmt
            .query_map([], |r| {
                Ok(DocumentSession {
                    agent: r.get(0)?,
                    session_id: r.get(1)?,
                    cwd: r.get(2)?,
                    first: r.get(3)?,
                    last: r.get(4)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?)
    }
}

impl Writer {
    /// Recheck current windows, cwd and exclusions after a possibly delayed filesystem batch.
    /// One transaction and one admission snapshot keep repeated observations cheap.
    pub fn record_documents(&mut self, documents: &[(DocumentSession, PathBuf, Millis)]) -> Result<()> {
        if documents.is_empty() {
            return Ok(());
        }
        let sessions: HashMap<_, _> = self
            .reader()
            .document_sessions()?
            .into_iter()
            .map(|s| ((s.agent.clone(), s.session_id.clone()), s))
            .collect();
        let excluded = self.reader().excluded_dirs()?;
        let tx = self.conn_mut().transaction()?;
        {
            let mut insert = tx.prepare(
                "INSERT INTO discovered_document (agent, session_id, cwd, path, at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT (agent, session_id, path) DO UPDATE SET cwd = excluded.cwd, at = excluded.at
                 WHERE discovered_document.cwd IS NOT excluded.cwd OR discovered_document.at < excluded.at",
            )?;
            for (snapshot, path, at) in documents {
                let Some(session) = sessions.get(&(snapshot.agent.clone(), snapshot.session_id.clone()))
                else {
                    continue;
                };
                let path = path.to_string_lossy();
                if session.cwd != snapshot.cwd
                    || *at < session.first.saturating_sub(DOCUMENT_WINDOW_MARGIN)
                    || *at > session.last.saturating_add(DOCUMENT_WINDOW_MARGIN)
                    || excluded
                        .iter()
                        .any(|dir| crate::is_under(&session.cwd, dir) || crate::is_under(&path, dir))
                {
                    continue;
                }
                insert.execute(params![session.agent, session.session_id, session.cwd, path, at])?;
            }
        }
        tx.commit()?;
        Ok(())
    }
}

/// A child output directory can be excluded without excluding its conversation's cwd.
pub(crate) fn purge_documents(tx: &rusqlite::Transaction<'_>, dir: &str) -> Result<()> {
    // A document version isolated from text extraction is kept by path too.
    let paths: Vec<String> = {
        let mut stmt =
            tx.prepare("SELECT path FROM discovered_document UNION SELECT path FROM document_quarantine")?;
        stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?
    };
    for path in paths.into_iter().filter(|path| crate::is_under(path, dir)) {
        let deleted = tx.execute("DELETE FROM discovered_document WHERE path = ?1", [&path])?
            + tx.execute("DELETE FROM document_quarantine WHERE path = ?1", [&path])?;
        if deleted > 0 {
            tx.execute("INSERT OR IGNORE INTO pending_log_cleanup (id) VALUES (1)", [])?;
        }
    }
    Ok(())
}
