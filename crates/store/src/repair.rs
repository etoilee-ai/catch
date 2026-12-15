//! Repairing the archive block by block (ADR-0008). A block is stored by `(file_id, version,
//! first_seq)`; once sealed its content never changes, and the open tail block only grows, keeping
//! its key. So a backup's block with the same key and the same record count holds the same records,
//! and an unreadable block can be replaced by that copy while everything else in the archive stays
//! as new as it is. A block no backup holds readable takes its whole file version with it, the unit
//! the archive replaces or deletes: the file is read again from its start while the agent keeps it.

use std::path::{Path, PathBuf};

use catch_domain::Cursor;
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};

use crate::archive::{block_text, corrupt, empty_cursor};
use crate::{Result, StoreError};

/// Where a block sits in the archive, and how many records it held when it was written.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct BlockKey {
    pub file_id: i64,
    pub version: i64,
    pub first_seq: i64,
    pub record_count: i64,
}

/// A block of the archive that cannot be read back as records, and the file it belongs to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Unreadable {
    pub key: BlockKey,
    pub agent: String,
    pub path: String,
}

/// The archive's blocks that cannot be decoded, which SQLite's own checks do not see because the
/// blocks are compressed BLOBs.
pub(crate) fn unreadable_blocks(archive: &Path) -> Result<Vec<Unreadable>> {
    let conn = Connection::open_with_flags(archive, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let mut stmt = conn.prepare(
        "SELECT b.file_id, b.version, b.first_seq, b.record_count, b.sealed, b.data, f.agent, f.path
         FROM block b JOIN source_file f ON f.id = b.file_id ORDER BY b.file_id, b.first_seq",
    )?;
    let mut rows = stmt.query([])?;
    let mut found = Vec::new();
    while let Some(row) = rows.next()? {
        if block_text(row.get(5)?, row.get(4)?).is_err() {
            let key = BlockKey {
                file_id: row.get(0)?,
                version: row.get(1)?,
                first_seq: row.get(2)?,
                record_count: row.get(3)?,
            };
            found.push(Unreadable { key, agent: row.get(6)?, path: row.get(7)? });
        }
    }
    Ok(found)
}

/// The archive being repaired, and the archives of the usable backups, newest first, open to read
/// the blocks they hold.
pub(crate) struct Copies {
    archive: Connection,
    backups: Vec<(PathBuf, Connection)>,
}

/// A block as a backup stores it.
struct Copy {
    sealed: bool,
    data: Vec<u8>,
    raw_bytes: i64,
}

impl Copies {
    pub fn open(archive: &Path, backups: impl IntoIterator<Item = PathBuf>) -> Result<Self> {
        let archive = Connection::open_with_flags(archive, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let backups = backups
            .into_iter()
            .map(|path| {
                let conn = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
                Ok((path, conn))
            })
            .collect::<Result<_>>()?;
        Ok(Self { archive, backups })
    }

    /// The newest backup archive that holds `block` readable, with as many records as it had, in
    /// a file it shows to be the same file.
    pub fn find(&self, block: &Unreadable) -> Result<Option<PathBuf>> {
        for (path, conn) in &self.backups {
            if copy(conn, block)?.is_some() && self.same_file(conn, block)? {
                return Ok(Some(path.clone()));
            }
        }
        Ok(None)
    }

    /// Whether the backup's file with `block`'s id is the archive's file. An id can name another
    /// file in a backup written before an earlier recovery went back to an older copy. The same
    /// path shows it is the same file, and so, for a file the agent moved since (as Codex does
    /// when a conversation is archived), does another block of the same version that both hold
    /// byte for byte: a block holds the file's own records.
    fn same_file(&self, backup: &Connection, block: &Unreadable) -> Result<bool> {
        let key = block.key;
        let path: Option<String> = backup
            .query_row(
                "SELECT path FROM source_file WHERE id = ?1 AND agent = ?2",
                params![key.file_id, block.agent],
                |row| row.get(0),
            )
            .optional()?;
        match path {
            None => return Ok(false),
            Some(path) if path == block.path => return Ok(true),
            Some(_) => {}
        }
        let mut stmt = self.archive.prepare(
            "SELECT first_seq, record_count, sealed, data FROM block
             WHERE file_id = ?1 AND version = ?2 AND first_seq != ?3",
        )?;
        let mut rows = stmt.query(params![key.file_id, key.version, key.first_seq])?;
        while let Some(row) = rows.next()? {
            let (first_seq, record_count, sealed, data): (i64, i64, bool, Vec<u8>) =
                (row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?);
            let shared: bool = backup.query_row(
                "SELECT EXISTS (SELECT 1 FROM block WHERE file_id = ?1 AND version = ?2 AND first_seq = ?3
                   AND record_count = ?4 AND sealed = ?5 AND data = ?6)",
                params![key.file_id, key.version, first_seq, record_count, sealed, data],
                |row| row.get(0),
            )?;
            if shared {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

/// The readable copy of `block` in the backup archive `conn`, of a file with the same agent.
/// Whether it is the same file is [`Copies::same_file`].
fn copy(conn: &Connection, block: &Unreadable) -> Result<Option<Copy>> {
    let key = block.key;
    let found = conn
        .query_row(
            "SELECT b.sealed, b.data, b.raw_bytes FROM block b JOIN source_file f ON f.id = b.file_id
             WHERE b.file_id = ?1 AND b.version = ?2 AND b.first_seq = ?3 AND b.record_count = ?4
               AND f.agent = ?5",
            params![key.file_id, key.version, key.first_seq, key.record_count, block.agent],
            |row| Ok(Copy { sealed: row.get(0)?, data: row.get(1)?, raw_bytes: row.get(2)? }),
        )
        .optional()?;
    let Some(found) = found else { return Ok(None) };
    let Ok(text) = block_text(found.data.clone(), found.sealed) else { return Ok(None) };
    let records = i64::try_from(text.lines().count()).map_err(corrupt)?;
    Ok((records == key.record_count).then_some(found))
}

/// Replaces each block in `repairs` with its copy from the backup archive named beside it, and
/// drops the current version of each file in `drops`, in one transaction: a crash leaves the
/// archive as it was, and the same repair can run again. A dropped file keeps its row, with a new
/// version, no records and a cursor that makes the next sync read it from its start; the index
/// forgets what it held of the old version when it sees the new one. Runs under the writer lock
/// with no writer open.
pub(crate) fn repair(archive: &Path, repairs: &[(Unreadable, PathBuf)], drops: &[i64]) -> Result<()> {
    let mut conn = Connection::open(archive)?;
    let tx = conn.transaction()?;
    let mut backups: Vec<(&Path, Connection)> = Vec::new();
    for (block, from) in repairs {
        let index = match backups.iter().position(|(path, _)| path == from) {
            Some(index) => index,
            None => {
                let conn = Connection::open_with_flags(from, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
                backups.push((from, conn));
                backups.len() - 1
            }
        };
        // The copy was checked when the repair was offered; a backup changed since fails here.
        let copy = copy(&backups[index].1, block)?
            .ok_or_else(|| StoreError::Corrupt(format!("the backup copy in {} changed", from.display())))?;
        let key = block.key;
        tx.execute(
            "UPDATE block SET sealed = ?5, raw_bytes = ?6, data = ?7
             WHERE file_id = ?1 AND version = ?2 AND first_seq = ?3 AND record_count = ?4",
            params![
                key.file_id,
                key.version,
                key.first_seq,
                key.record_count,
                copy.sealed,
                copy.raw_bytes,
                copy.data
            ],
        )?;
    }
    let reset = serde_json::to_string::<Cursor>(&empty_cursor()).map_err(corrupt)?;
    for file_id in drops {
        tx.execute("DELETE FROM block WHERE file_id = ?1", [file_id])?;
        tx.execute(
            "UPDATE source_file SET version = version + 1, record_count = 0, cursor = ?2 WHERE id = ?1",
            params![file_id, reset],
        )?;
    }
    tx.commit()?;
    Ok(())
}
