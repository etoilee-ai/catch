//! Archiving a file's records one at a time, in one transaction per read of the file, so that
//! storing holds an open block and the record being added rather than everything that was read.

use catch_domain::{Cursor, FileRole};
use rusqlite::{OptionalExtension, Transaction, params};

use super::{FileKey, FileState, corrupt, file_row, insert_file, update_file};
use crate::{Result, Writer};

/// A block is sealed (compressed) once its records reach this many bytes.
const BLOCK_BYTES: usize = 64 * 1024;
const ZSTD_LEVEL: i32 = 9;

/// Where the records of one read of a file go.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecordsWrite {
    /// After the records of the file's current version.
    Append,
    /// Into a new version that replaces the current one, after a source rewrite or an archive
    /// refresh.
    Replace,
}

/// Records being archived for one file. Nothing is stored unless [`RecordWriter::finish`]
/// commits: dropping the writer, after an error or a panic in the read, leaves the archive as it
/// was, the file's previous version included.
pub struct RecordWriter<'w> {
    tx: Transaction<'w>,
    state: FileState,
    role: FileRole,
    /// The open block: its first sequence number, its records and their bytes.
    first_seq: u64,
    count: u64,
    data: Vec<u8>,
}

impl Writer {
    /// Starts archiving records read from a file.
    pub fn write_records(
        &mut self,
        key: FileKey<'_>,
        role: FileRole,
        write: RecordsWrite,
    ) -> Result<RecordWriter<'_>> {
        let tx = self.conn_mut().transaction()?;
        let mut state = match file_row(&tx, key)? {
            Some(state) => state,
            None => insert_file(&tx, key, role)?,
        };
        let (first_seq, count, data) = match write {
            RecordsWrite::Append => open_block(&tx, &state)?.unwrap_or((state.record_count, 0, Vec::new())),
            RecordsWrite::Replace => {
                tx.execute("DELETE FROM block WHERE file_id = ?1", [state.id])?;
                state.version += 1;
                (0, 0, Vec::new())
            }
        };
        Ok(RecordWriter { tx, state, role, first_seq, count, data })
    }

    /// Adds records read after the cursor to the file's current version.
    pub fn append(
        &mut self,
        key: FileKey<'_>,
        role: FileRole,
        cursor: &Cursor,
        records: &[String],
        strip_version: u32,
    ) -> Result<FileState> {
        self.write_all(key, role, RecordsWrite::Append, cursor, records, strip_version)
    }

    /// Replaces archived content after a source rewrite or an archive refresh.
    pub fn replace(
        &mut self,
        key: FileKey<'_>,
        role: FileRole,
        cursor: &Cursor,
        records: &[String],
        strip_version: u32,
    ) -> Result<FileState> {
        self.write_all(key, role, RecordsWrite::Replace, cursor, records, strip_version)
    }

    fn write_all(
        &mut self,
        key: FileKey<'_>,
        role: FileRole,
        write: RecordsWrite,
        cursor: &Cursor,
        records: &[String],
        strip_version: u32,
    ) -> Result<FileState> {
        let mut writer = self.write_records(key, role, write)?;
        for record in records {
            writer.push(record)?;
        }
        writer.finish(cursor, strip_version)
    }
}

impl RecordWriter<'_> {
    /// Adds the next record, sealing the open block once it is full. A file whose conversation
    /// ran in an excluded directory stores none.
    pub fn push(&mut self, record: &str) -> Result<()> {
        if self.state.excluded {
            return Ok(());
        }
        self.data.extend_from_slice(record.as_bytes());
        self.data.push(b'\n');
        self.count += 1;
        if self.data.len() >= BLOCK_BYTES {
            self.save_block(true)?;
            self.first_seq += self.count;
            self.count = 0;
            self.data.clear();
        }
        Ok(())
    }

    /// Stores the records pushed and the cursor after them, together.
    pub fn finish(mut self, cursor: &Cursor, strip_version: u32) -> Result<FileState> {
        let record_count = if self.state.excluded {
            0
        } else {
            if self.count > 0 {
                self.save_block(false)?;
            }
            self.first_seq + self.count
        };
        let state = update_file(&self.tx, &self.state, self.role, cursor, record_count, strip_version)?;
        self.tx.commit()?;
        Ok(state)
    }

    fn save_block(&mut self, sealed: bool) -> Result<()> {
        let data =
            if sealed { zstd::encode_all(self.data.as_slice(), ZSTD_LEVEL)? } else { self.data.clone() };
        self.tx.execute(
            "INSERT INTO block (file_id, version, first_seq, record_count, raw_bytes, sealed, data)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT (file_id, version, first_seq) DO UPDATE SET
               record_count = ?4, raw_bytes = ?5, sealed = ?6, data = ?7",
            params![
                self.state.id,
                self.state.version,
                i64::try_from(self.first_seq).map_err(corrupt)?,
                i64::try_from(self.count).map_err(corrupt)?,
                i64::try_from(self.data.len()).map_err(corrupt)?,
                sealed,
                data
            ],
        )?;
        Ok(())
    }
}

/// The current version's open tail block, which appended records continue.
fn open_block(tx: &Transaction<'_>, state: &FileState) -> Result<Option<(u64, u64, Vec<u8>)>> {
    let tail: Option<(i64, i64, Vec<u8>)> = tx
        .query_row(
            "SELECT first_seq, record_count, data FROM block WHERE file_id = ?1 AND version = ?2 AND sealed = 0",
            params![state.id, state.version],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    tail.map(|(first, count, data)| {
        Ok((u64::try_from(first).map_err(corrupt)?, u64::try_from(count).map_err(corrupt)?, data))
    })
    .transpose()
}
