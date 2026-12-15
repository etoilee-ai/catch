//! Tool calls recorded in the index, including calls whose source has gone offline.
use crate::{Reader, Result};
use rusqlite::params;

pub struct MarkdownSession {
    pub agent: String,
    pub session_id: String,
    pub project_id: String,
    pub project_name: Option<String>,
    pub source_title: Option<String>,
    pub first_prompt: Option<String>,
    pub started_at: Option<i64>,
    /// File cursors and the applied receipt revision for this conversation. Late receipts
    /// change which prompts belong in the document even when every file cursor is unchanged.
    pub progress: String,
}

pub struct RecordedTool {
    pub name: String,
    pub target: Option<String>,
    pub sidechain: bool,
    pub at: Option<i64>,
}

impl Reader {
    /// Library membership follows indexed conversations, including hidden projects and archives.
    pub fn markdown_sessions(&self) -> Result<Vec<MarkdownSession>> {
        let mut query = self.conn.prepare(
            "WITH progress AS (
               SELECT f.agent, p.session_id,
                 group_concat(printf('%d/%d/%d/%d/%d/%s', f.id, f.version, f.record_count,
                   p.version, p.next_seq, f.role), ',' ORDER BY f.id) AS stamp
               FROM idx.file_progress p JOIN source_file f ON f.id = p.file_id
               WHERE f.excluded_by IS NULL GROUP BY f.agent, p.session_id),
             receipts AS (
               SELECT agent, session_id, max(revision) AS revision FROM input_receipt
               WHERE delivery = 'inserted' AND revision <= (SELECT revision FROM idx.input_receipt_progress)
               GROUP BY agent, session_id)
             SELECT s.agent, s.session_id, coalesce(s.project_id, ''), e.name,
               s.source_title, s.first_prompt, s.started_at,
               coalesce(p.stamp, '') || ':' || coalesce(r.revision, 0)
             FROM idx.visible_session s LEFT JOIN settings.project_edit e ON e.project_id = s.project_id
             LEFT JOIN receipts r ON r.agent = s.agent AND r.session_id = s.session_id
             LEFT JOIN progress p ON p.agent = s.agent AND p.session_id = s.session_id",
        )?;
        let rows = query.query_map([], |r| {
            Ok(MarkdownSession {
                agent: r.get(0)?,
                session_id: r.get(1)?,
                project_id: r.get(2)?,
                project_name: r.get(3)?,
                source_title: r.get(4)?,
                first_prompt: r.get(5)?,
                started_at: r.get(6)?,
                progress: r.get(7)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn recorded_tools(&self, agent: &str, session: &str) -> Result<Vec<RecordedTool>> {
        let mut query = self.conn.prepare(
            "SELECT name, target, sidechain, at FROM idx.tool_call WHERE agent=?1 AND session_id=?2
             ORDER BY at IS NULL, at, file_id, seq, rowid",
        )?;
        let rows = query.query_map(params![agent, session], |r| {
            Ok(RecordedTool { name: r.get(0)?, target: r.get(1)?, sidechain: r.get(2)?, at: r.get(3)? })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}
