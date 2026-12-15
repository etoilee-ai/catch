//! A source record's normalized input evidence. No message body or inferred send association.

use catch_domain::InputProvenance;
use rusqlite::{OptionalExtension, Transaction, params};

use crate::{Reader, Result, archive::corrupt};

impl Reader {
    /// Evidence for an indexed record, identified by its archive locator. Absence means it has
    /// not been indexed as an input, never proof of interactive authorship.
    pub fn input_provenance(&self, file_id: i64, seq: u64) -> Result<Option<InputProvenance>> {
        let data: Option<String> = self
            .conn
            .query_row(
                "SELECT data FROM idx.input_provenance WHERE file_id = ?1 AND seq = ?2",
                params![file_id, i64::try_from(seq).map_err(corrupt)?],
                |row| row.get(0),
            )
            .optional()?;
        data.map(|data| serde_json::from_str(&data).map_err(corrupt)).transpose()
    }
}

pub(crate) fn index(tx: &Transaction<'_>, file_id: i64, seq: i64, input: &InputProvenance) -> Result<()> {
    tx.execute(
        "INSERT INTO idx.input_provenance (file_id, seq, data) VALUES (?1, ?2, ?3)",
        params![file_id, seq, serde_json::to_string(input).map_err(corrupt)?],
    )?;
    Ok(())
}
