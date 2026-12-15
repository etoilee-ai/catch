//! Lightweight identities for projections that share the project list's activity order.
use crate::{Reader, Result};
use catch_domain::AgentId;

impl Reader {
    /// All indexed conversation keys in project-list order, including hidden and archived
    /// conversations whose registered Markdown documents remain readable.
    pub fn session_keys_by_activity(&self) -> Result<Vec<(AgentId, String)>> {
        let mut query = self.conn.prepare(&format!(
            "SELECT s.agent, s.session_id FROM idx.visible_session s ORDER BY {}",
            crate::query_sql::SESSION_ORDER
        ))?;
        let rows = query.query_map([], |row| Ok((AgentId(row.get(0)?), row.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}
