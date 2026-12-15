//! Exact native input bindings; bodies, hashes and time windows never participate.
use std::collections::HashMap;

use catch_domain::{InputDelivery, InputProvenance, InputReceipt, OriginEvidence};
use rusqlite::{Connection, OptionalExtension, Transaction, params};

use crate::{Reader, Result, StoreError, Writer, archive::corrupt};

// CROSS JOIN keeps the new receipt range outermost. Unary + removes TEXT affinity so
// SQLite can seek the native-ID expression index instead of scanning every input.
pub(crate) const RECONCILE_SQL: &str = "UPDATE idx.file_progress SET version = -1 WHERE file_id IN (
    SELECT p.file_id FROM input_receipt r CROSS JOIN idx.input_provenance p
    JOIN idx.file_progress f ON f.file_id = p.file_id JOIN source_file s ON s.id = p.file_id
    WHERE r.revision > ?1 AND r.revision <= ?2 AND r.delivery = 'inserted'
    AND json_extract(p.data, '$.source_input_id') = +r.source_input_id
    AND r.agent = s.agent AND r.session_id = f.session_id)";

impl Reader {
    pub fn input_receipt(&self, submission_id: &str) -> Result<Option<InputReceipt>> {
        latest(&self.conn, submission_id)
    }
}

fn latest(conn: &Connection, id: &str) -> Result<Option<InputReceipt>> {
    let data: Option<String> = conn
        .query_row(
            "SELECT data FROM input_receipt WHERE submission_id = ?1 ORDER BY revision DESC LIMIT 1",
            [id],
            |row| row.get(0),
        )
        .optional()?;
    data.map(|s| serde_json::from_str(&s).map_err(corrupt)).transpose()
}

impl Writer {
    /// Commits the authority first. Index catch-up is independently retriable after a crash.
    pub fn record_input_receipt(&mut self, receipt: &InputReceipt) -> Result<bool> {
        let inserted = receipt.delivery == InputDelivery::Inserted;
        if receipt.submission_id.is_empty()
            || receipt.agent.is_empty()
            || receipt.session_id.is_empty()
            || receipt.cwd.is_empty()
            || inserted != receipt.source_input_id.is_some()
            || receipt.source_input_id.as_ref().is_some_and(String::is_empty)
        {
            return Err(StoreError::InvalidInputReceipt);
        }
        let tx = self.conn_mut().transaction()?;
        if crate::purge::exclusion(&tx, &receipt.agent, Some(&receipt.session_id), Some(&receipt.cwd))?
            .is_some()
        {
            return Ok(false);
        }
        if let Some(previous) = latest(&tx, &receipt.submission_id)? {
            if previous.agent != receipt.agent
                || previous.session_id != receipt.session_id
                || previous.cwd != receipt.cwd
                || previous.origin != receipt.origin
            {
                return Err(StoreError::InvalidInputReceipt);
            }
            if previous == *receipt {
                return Ok(false);
            }
            if previous.delivery != InputDelivery::Unconfirmed {
                if inserted {
                    return Err(StoreError::InvalidInputReceipt);
                }
                return Ok(false);
            }
        }
        if inserted {
            let collision: bool = tx.query_row(
                "SELECT EXISTS (SELECT 1 FROM input_receipt WHERE agent = ?1 AND session_id = ?2
                 AND source_input_id = ?3 AND delivery = 'inserted')",
                params![receipt.agent, receipt.session_id, receipt.source_input_id],
                |row| row.get(0),
            )?;
            if collision {
                return Err(StoreError::InvalidInputReceipt);
            }
        }
        let delivery = match receipt.delivery {
            InputDelivery::Unconfirmed => "unconfirmed",
            InputDelivery::Inserted => "inserted",
            InputDelivery::Rejected => "rejected",
        };
        tx.execute("INSERT INTO input_receipt (submission_id, agent, session_id, cwd, delivery, source_input_id, data)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)", params![receipt.submission_id, receipt.agent,
            receipt.session_id, receipt.cwd, delivery, receipt.source_input_id,
            serde_json::to_string(receipt).map_err(corrupt)?])?;
        tx.commit()?;
        Ok(true)
    }

    /// A binding may arrive after its source record was indexed. Reset only files with that
    /// exact native identifier in that exact conversation, then replay through the normal parser.
    pub fn reconcile_input_receipts(&mut self) -> Result<()> {
        let tx = self.conn_mut().transaction()?;
        let (revision, applied): (i64, i64) = tx.query_row(
            "SELECT coalesce((SELECT max(revision) FROM input_receipt), 0), revision
             FROM idx.input_receipt_progress",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if revision <= applied {
            return Ok(());
        }
        tx.execute(RECONCILE_SQL, params![applied, revision])?;
        tx.execute("UPDATE idx.input_receipt_progress SET revision = ?1", [revision])?;
        tx.commit()?;
        Ok(())
    }
}

pub(crate) fn resolve(
    conn: &Connection,
    agent: &str,
    session: &str,
    input: &InputProvenance,
) -> Result<InputProvenance> {
    let Some(id) = &input.source_input_id else { return Ok(input.clone()) };
    let data: Option<String> = conn
        .query_row(
            "SELECT data FROM input_receipt WHERE agent = ?1
        AND session_id = ?2 AND source_input_id = ?3 AND delivery = 'inserted'",
            params![agent, session, id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(data) = data else { return Ok(input.clone()) };
    let receipt: InputReceipt = serde_json::from_str(&data).map_err(corrupt)?;
    if receipt.origin == catch_domain::InputOrigin::Unknown {
        return Ok(input.clone());
    }
    Ok(InputProvenance {
        origin: receipt.origin,
        evidence: OriginEvidence::CatchReceipt,
        source_input_id: Some(id.clone()),
    })
}

impl Writer {
    /// Completes receipt-only exclusions after archive replay has restored session directories.
    /// Pending or quarantined archive work cannot establish that a receipt's older cwd is current.
    pub fn purge_unindexed_input_receipts(&mut self) -> Result<()> {
        let dirs = self.reader().excluded_dirs()?;
        if dirs.is_empty() {
            return Ok(());
        }
        let tx = self.conn_mut().transaction()?;
        purge(&tx, &dirs, true)?;
        tx.commit()?;
        Ok(())
    }
}

pub(crate) fn purge(tx: &Transaction<'_>, dirs: &[impl AsRef<str>], unindexed_only: bool) -> Result<()> {
    let sessions = {
        let mut query = tx.prepare(
            "SELECT DISTINCT r.agent, r.session_id, r.cwd, s.cwd
            FROM input_receipt r LEFT JOIN idx.session s
            ON s.agent = r.agent AND s.session_id = r.session_id
            WHERE NOT ?1 OR s.cwd IS NULL",
        )?;
        query
            .query_map([unindexed_only], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    let mut awaiting = HashMap::new();
    for (agent, session, receipt_cwd, indexed_cwd) in sessions {
        let cwd = indexed_cwd.as_deref().unwrap_or(&receipt_cwd);
        if !dirs.iter().any(|dir| crate::is_under(cwd, dir.as_ref())) {
            continue;
        }
        if indexed_cwd.is_none() {
            // Archive records can name this session's real directory only after parsing.
            // Check once per affected agent, never once per receipt or across other agents.
            let pending = match awaiting.get(&agent) {
                Some(pending) => *pending,
                None => {
                    let pending = awaiting_directory(tx, &agent)?;
                    awaiting.insert(agent.clone(), pending);
                    pending
                }
            };
            if pending {
                continue;
            }
        }
        let deleted = tx.execute(
            "DELETE FROM input_receipt WHERE agent = ?1 AND session_id = ?2",
            params![agent, session],
        )?;
        if deleted > 0 {
            tx.execute("INSERT OR IGNORE INTO pending_log_cleanup (id) VALUES (1)", [])?;
        }
    }
    Ok(())
}

fn awaiting_directory(conn: &Connection, agent: &str) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM source_file f
         LEFT JOIN idx.file_progress p ON p.file_id = f.id
         WHERE f.agent = ?1 AND f.excluded_by IS NULL AND f.record_count > 0
         AND (p.file_id IS NULL OR p.version != f.version OR p.next_seq < f.record_count))",
        [agent],
        |row| row.get(0),
    )?)
}

#[cfg(test)]
mod tests;
