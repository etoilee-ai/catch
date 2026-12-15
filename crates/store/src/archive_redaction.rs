//! Updates only reduced record bodies; source identity, cursors and record sequences stay fixed.

use std::collections::BTreeMap;

use rusqlite::params;

use crate::archive::block_text;
use crate::{Result, StoreError, Writer};

impl Writer {
    /// Persists an adapter's privacy repair before those records are indexed. The adapter must
    /// preserve indexing facts. Keeping each file's update atomic makes interrupted replay safe.
    pub fn redact_archived_records(
        &mut self,
        file_id: i64,
        version: i64,
        replacements: &[(u64, String)],
    ) -> Result<()> {
        if replacements.is_empty() {
            return Ok(());
        }
        let replacements: BTreeMap<_, _> = replacements.iter().map(|(seq, line)| (*seq, line)).collect();
        let archive_path = std::path::PathBuf::from(self.conn().path().unwrap_or(crate::ARCHIVE));
        let tx = self.conn_mut().transaction()?;
        let blocks = {
            let mut stmt = tx.prepare(
                "SELECT first_seq, sealed, data FROM block WHERE file_id = ?1 AND version = ?2
                 ORDER BY first_seq",
            )?;
            stmt.query_map(params![file_id, version], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, bool>(1)?, row.get::<_, Vec<u8>>(2)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?
        };
        for (first_seq, sealed, data) in blocks {
            let text =
                block_text(data, sealed).map_err(|_| StoreError::Damaged { path: archive_path.clone() })?;
            let mut changed = false;
            let mut reduced = String::new();
            for (seq, line) in
                (u64::try_from(first_seq).map_err(crate::archive::corrupt)?..).zip(text.lines())
            {
                let replacement = replacements.get(&seq);
                let line = match replacement {
                    Some(replacement) => {
                        changed |= replacement.as_str() != line;
                        replacement.as_str()
                    }
                    None => line,
                };
                reduced.push_str(line);
                reduced.push('\n');
            }
            if changed {
                let raw_bytes = i64::try_from(reduced.len()).map_err(crate::archive::corrupt)?;
                let data =
                    if sealed { zstd::encode_all(reduced.as_bytes(), 3)? } else { reduced.into_bytes() };
                tx.execute(
                    "UPDATE block SET data = ?4, raw_bytes = ?5
                     WHERE file_id = ?1 AND version = ?2 AND first_seq = ?3",
                    params![file_id, version, first_seq, data, raw_bytes],
                )?;
            }
        }
        tx.commit()?;
        Ok(())
    }
}
