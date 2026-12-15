use crate::{Reader, Result};

impl Reader {
    /// Keep a multi-query read on stable archive, index and settings versions.
    /// The callback receives only the read API; the transaction never lends write admission.
    pub fn with_snapshot<T>(&self, read: impl FnOnce(&Self) -> Result<T>) -> Result<T> {
        let transaction = self.conn.unchecked_transaction()?;
        // Pin each attached database before the callback observes any facts. A later replace
        // can commit while these WAL snapshots retain the records and index rows being read.
        transaction.query_row(
            "SELECT EXISTS (SELECT 1 FROM source_file),
                    EXISTS (SELECT 1 FROM idx.file_progress),
                    EXISTS (SELECT 1 FROM settings.project_edit)",
            [],
            |_| Ok(()),
        )?;
        let value = read(self)?;
        transaction.commit()?;
        Ok(value)
    }
}
