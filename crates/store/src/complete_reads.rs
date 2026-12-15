//! When a sync last read every file of each agent (ADR-0015 §5). It is kept in the archive, whose
//! contents it describes: rebuilding the index keeps it, and a restored backup brings back the
//! time of the sync it was taken after.

use std::collections::HashMap;

use catch_domain::Millis;
use rusqlite::params;

use crate::{Reader, Result, Writer};

impl Writer {
    /// Records that a sync read every file of each of `agents` at `at`.
    pub fn record_complete_reads<'a>(
        &mut self,
        agents: impl IntoIterator<Item = &'a str>,
        at: Millis,
    ) -> Result<()> {
        let tx = self.conn_mut().transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO complete_read (agent, at) VALUES (?1, ?2)
                 ON CONFLICT (agent) DO UPDATE SET at = excluded.at",
            )?;
            for agent in agents {
                stmt.execute(params![agent, at])?;
            }
        }
        tx.commit()?;
        Ok(())
    }
}

impl Reader {
    /// When a sync last read every file of each agent, for the agents one ever did.
    pub fn complete_reads(&self) -> Result<HashMap<String, Millis>> {
        let mut stmt = self.conn.prepare("SELECT agent, at FROM complete_read")?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

#[cfg(test)]
mod tests {
    use crate::Writer;

    #[test]
    fn each_agent_keeps_the_time_of_its_latest_complete_read() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        assert!(writer.reader().complete_reads().unwrap().is_empty());
        writer.record_complete_reads(["claude-code", "codex"], 10).unwrap();
        writer.record_complete_reads(["claude-code"], 20).unwrap();
        let reads = writer.reader().complete_reads().unwrap();
        assert_eq!((reads["claude-code"], reads["codex"], reads.len()), (20, 10, 2));
        drop(writer);
        // Kept with the archive, not with the index a recovery rebuilds.
        std::fs::remove_file(dir.path().join("index.db")).unwrap();
        let writer = Writer::open(dir.path()).unwrap();
        assert_eq!(writer.reader().complete_reads().unwrap()["claude-code"], 20);
        drop(writer);
        dir.close().unwrap();
    }
}
