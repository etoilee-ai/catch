//! The archive: each source file's current version as blocks of records (ADR-0001 §3–§6), and the
//! observations of working directories (§7).

use std::collections::{BTreeSet, HashMap};

use catch_domain::{Cursor, FileRole};
use rusqlite::{Connection, OptionalExtension, Transaction, params};

use crate::paths::is_under;
use crate::{Reader, Result, StoreError, Writer, index, purge};

#[derive(Debug, Clone, Copy)]
pub struct FileKey<'a> {
    pub agent: &'a str,
    pub path: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileState {
    pub id: i64,
    pub version: i64,
    pub record_count: u64,
    pub cursor: Cursor,
    pub strip_version: u32,
    /// The file's conversation ran in an excluded directory: its records are not stored.
    pub excluded: bool,
    /// The agent keeps the file with the conversations the user archived.
    pub archived: bool,
}

pub(crate) fn role_name(role: FileRole) -> &'static str {
    match role {
        FileRole::Main => "main",
        FileRole::Sidechain => "sidechain",
    }
}

pub(crate) fn role_from(name: &str) -> FileRole {
    if name == "sidechain" { FileRole::Sidechain } else { FileRole::Main }
}

pub(crate) fn corrupt(err: impl std::fmt::Display) -> StoreError {
    StoreError::Corrupt(err.to_string())
}

pub(crate) const RECORDS_SQL: &str = "SELECT first_seq, sealed, data FROM block
             WHERE file_id = ?1 AND version = ?2 AND first_seq + record_count > ?3 ORDER BY first_seq";

impl Reader {
    pub fn file(&self, key: FileKey<'_>) -> Result<Option<FileState>> {
        file_row(&self.conn, key)
    }

    /// Records of a file version from `from_seq` on, with their sequence numbers.
    pub fn records(&self, file_id: i64, version: i64, from_seq: u64) -> Result<Vec<(u64, String)>> {
        let mut out = Vec::new();
        self.each_record(file_id, version, from_seq, |seq, record| -> Result<()> {
            out.push((seq, record.to_owned()));
            Ok(())
        })?;
        Ok(out)
    }

    /// Gives each record of a file version from `from_seq` on to `visit` in order, holding one
    /// block at a time rather than the version's transcript.
    pub fn each_record<E: From<StoreError>>(
        &self,
        file_id: i64,
        version: i64,
        from_seq: u64,
        visit: impl FnMut(u64, &str) -> std::result::Result<(), E>,
    ) -> std::result::Result<(), E> {
        each_record(&self.conn, file_id, version, from_seq..u64::MAX, visit)
    }

    /// The records at `seqs` of the file's current version, reading only the blocks from the first
    /// of them to the last; none for a file the archive does not hold.
    pub fn archived_records(&self, key: FileKey<'_>, seqs: &BTreeSet<u64>) -> Result<HashMap<u64, String>> {
        let mut found = HashMap::new();
        let (Some(file), Some(&first), Some(&last)) = (self.file(key)?, seqs.first(), seqs.last()) else {
            return Ok(found);
        };
        each_record(&self.conn, file.id, file.version, first..last.saturating_add(1), |seq, record| {
            if seqs.contains(&seq) {
                found.insert(seq, record.to_owned());
            }
            Ok::<_, StoreError>(())
        })?;
        Ok(found)
    }

    /// The file's first archived record, without loading the rest of its transcript.
    pub fn first_record(&self, file_id: i64, version: i64) -> Result<Option<String>> {
        let block = self
            .conn
            .query_row(
                "SELECT sealed, data FROM block WHERE file_id = ?1 AND version = ?2 AND first_seq = 0",
                params![file_id, version],
                |row| Ok((row.get::<_, bool>(0)?, row.get::<_, Vec<u8>>(1)?)),
            )
            .optional()?;
        let Some((sealed, data)) = block else { return Ok(None) };
        Ok(block_text(data, sealed).map_err(|_| self.damaged_archive())?.lines().next().map(str::to_owned))
    }

    fn damaged_archive(&self) -> StoreError {
        StoreError::Damaged { path: self.conn.path().unwrap_or(crate::ARCHIVE).into() }
    }

    /// The working directories of indexed conversations in `dir` or below it.
    pub fn working_directories_under(&self, dir: &str) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare("SELECT DISTINCT cwd FROM idx.session WHERE cwd IS NOT NULL")?;
        let cwds = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let mut under = Vec::new();
        for cwd in cwds {
            let cwd = cwd?;
            if is_under(&cwd, dir) {
                under.push(cwd);
            }
        }
        Ok(under)
    }
}

pub(crate) fn block_text(data: Vec<u8>, sealed: bool) -> Result<String> {
    let raw = if sealed { zstd::decode_all(data.as_slice())? } else { data };
    String::from_utf8(raw).map_err(corrupt)
}

/// Gives the records of a file version whose sequence numbers lie in `seqs` to `visit` in order,
/// one block at a time; a transaction can index them as it reads them.
pub(crate) fn each_record<E: From<StoreError>>(
    conn: &Connection,
    file_id: i64,
    version: i64,
    seqs: std::ops::Range<u64>,
    mut visit: impl FnMut(u64, &str) -> std::result::Result<(), E>,
) -> std::result::Result<(), E> {
    let damaged = || StoreError::Damaged { path: conn.path().unwrap_or(crate::ARCHIVE).into() };
    let mut stmt = conn.prepare(RECORDS_SQL).map_err(StoreError::from)?;
    let from = i64::try_from(seqs.start).map_err(corrupt)?;
    let mut blocks = stmt.query(params![file_id, version, from]).map_err(StoreError::from)?;
    while let Some(block) = blocks.next().map_err(StoreError::from)? {
        let (first, sealed, data): (i64, bool, Vec<u8>) = (
            block.get(0).map_err(StoreError::from)?,
            block.get(1).map_err(StoreError::from)?,
            block.get(2).map_err(StoreError::from)?,
        );
        let first = u64::try_from(first).map_err(corrupt)?;
        let text = block_text(data, sealed).map_err(|_| damaged())?;
        for (seq, record) in (first..).zip(text.lines()) {
            if seq >= seqs.end {
                return Ok(());
            }
            if seq >= seqs.start {
                visit(seq, record)?;
            }
        }
    }
    Ok(())
}

impl Writer {
    /// Stores nothing of what was read from a file whose conversation belongs to excluded
    /// directory `dir`: the file is marked so its cursor keeps following it while its records
    /// are refused, and what is already held of the file and of its conversation is deleted.
    pub fn exclude_file(
        &mut self,
        key: FileKey<'_>,
        role: FileRole,
        cursor: &Cursor,
        session_id: Option<&str>,
        dir: &str,
    ) -> Result<FileState> {
        let tx = self.conn_mut().transaction()?;
        let state = match file_row(&tx, key)? {
            Some(state) => state,
            None => insert_file(&tx, key, role)?,
        };
        purge::exclude(&tx, state.id, key.agent, session_id, dir)?;
        tx.execute(
            "UPDATE source_file SET role = ?2, cursor = ?3 WHERE id = ?1",
            params![state.id, role_name(role), serde_json::to_string(cursor).map_err(corrupt)?],
        )?;
        tx.commit()?;
        Ok(FileState { cursor: *cursor, record_count: 0, excluded: true, ..state })
    }

    /// Gives the file archived at `from` the path `to` where the agent moved it, keeping its
    /// records and reading position; false when nothing is archived at `from` or something already
    /// is at `to`.
    pub fn move_file(&mut self, agent: &str, from: &str, to: &str) -> Result<bool> {
        let tx = self.conn_mut().transaction()?;
        let moved = tx.execute(
            "UPDATE source_file SET path = ?3 WHERE agent = ?1 AND path = ?2
               AND NOT EXISTS (SELECT 1 FROM source_file WHERE agent = ?1 AND path = ?3)",
            params![agent, from, to],
        )?;
        if moved > 0 {
            // A new source location may be readable now; archived parsing still refers to the
            // same file version, so keep its quarantine when the agent moves the conversation.
            tx.execute(
                "DELETE FROM source_quarantine WHERE agent = ?1 AND path = ?2 AND stage = 'source'",
                params![agent, from],
            )?;
            tx.execute("UPDATE OR REPLACE source_quarantine SET path = ?3 WHERE agent = ?1 AND path = ?2 AND stage = 'archive'", params![agent, from, to])?;
        }
        tx.commit()?;
        Ok(moved > 0)
    }

    /// Records whether the agent keeps the file with the conversations the user archived, and
    /// what that makes of its conversation in the index.
    pub fn set_archived(&mut self, key: FileKey<'_>, archived: bool) -> Result<()> {
        let tx = self.conn_mut().transaction()?;
        tx.execute(
            "UPDATE source_file SET archived = ?3 WHERE agent = ?1 AND path = ?2",
            params![key.agent, key.path, archived],
        )?;
        let session: Option<String> = tx
            .query_row(
                "SELECT p.session_id FROM source_file f JOIN idx.file_progress p ON p.file_id = f.id
                 WHERE f.agent = ?1 AND f.path = ?2",
                params![key.agent, key.path],
                |row| row.get(0),
            )
            .optional()?
            .flatten();
        if let Some(session_id) = session {
            index::refresh_archived(&tx, key.agent, &session_id)?;
        }
        tx.commit()?;
        Ok(())
    }
}

fn file_row(conn: &Connection, key: FileKey<'_>) -> Result<Option<FileState>> {
    let row = conn
        .query_row(
            "SELECT id, version, record_count, cursor, excluded_by IS NOT NULL, archived, strip_version
             FROM source_file
             WHERE agent = ?1 AND path = ?2",
            params![key.agent, key.path],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                ))
            },
        )
        .optional()?;
    row.map(|(id, version, count, cursor, excluded, archived, strip_version)| {
        Ok(FileState {
            id,
            version,
            record_count: u64::try_from(count).map_err(corrupt)?,
            cursor: serde_json::from_str(&cursor).map_err(corrupt)?,
            strip_version,
            excluded,
            archived,
        })
    })
    .transpose()
}

fn insert_file(tx: &Transaction<'_>, key: FileKey<'_>, role: FileRole) -> Result<FileState> {
    tx.execute(
        "INSERT INTO source_file (agent, path, role, version, record_count, cursor, strip_version)
         VALUES (?1, ?2, ?3, 1, 0, 'null', 0)",
        params![key.agent, key.path, role_name(role)],
    )?;
    Ok(FileState {
        id: tx.last_insert_rowid(),
        version: 1,
        record_count: 0,
        cursor: empty_cursor(),
        strip_version: 0,
        excluded: false,
        archived: false,
    })
}

/// The position before anything of a file was read: it matches no file with content, so the next
/// read takes the whole file as a new version.
pub(crate) fn empty_cursor() -> Cursor {
    Cursor {
        offset: 0,
        fingerprint: catch_domain::Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
        size: 0,
        modified: 0,
        compressed: false,
    }
}

fn update_file(
    tx: &Transaction<'_>,
    state: &FileState,
    role: FileRole,
    cursor: &Cursor,
    record_count: u64,
    strip_version: u32,
) -> Result<FileState> {
    tx.execute(
        "UPDATE source_file SET role = ?2, version = ?3, record_count = ?4, cursor = ?5, strip_version = ?6
         WHERE id = ?1",
        params![
            state.id,
            role_name(role),
            state.version,
            i64::try_from(record_count).map_err(corrupt)?,
            serde_json::to_string(cursor).map_err(corrupt)?,
            strip_version
        ],
    )?;
    Ok(FileState { cursor: *cursor, record_count, strip_version, ..*state })
}

mod write;
pub use write::{RecordWriter, RecordsWrite};

#[cfg(test)]
mod format_tests;

#[cfg(test)]
mod tests {
    use catch_domain::Fingerprint;

    use super::*;

    fn cursor(offset: u64) -> Cursor {
        let fingerprint = Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 };
        Cursor { offset, fingerprint, size: offset, modified: 0, compressed: false }
    }

    const KEY: FileKey<'static> = FileKey { agent: "claude-code", path: "/s.jsonl" };

    #[test]
    fn appends_fill_and_seal_blocks_and_read_back_in_order() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let big: Vec<String> =
            (0..300).map(|i| format!("{{\"n\":{i},\"pad\":\"{}\"}}", "x".repeat(400))).collect();
        writer.append(KEY, FileRole::Main, &cursor(1), &big[..100], 1).unwrap();
        let state = writer.append(KEY, FileRole::Main, &cursor(2), &big[100..], 1).unwrap();
        assert_eq!(state.record_count, 300);
        assert_eq!(state.cursor.offset, 2);

        let sealed: i64 =
            writer.conn().query_row("SELECT count(*) FROM block WHERE sealed = 1", [], |r| r.get(0)).unwrap();
        assert!(sealed >= 1);
        let back = writer.reader().records(state.id, state.version, 0).unwrap();
        assert_eq!(back.len(), 300);
        assert!(back.iter().enumerate().all(|(i, (seq, line))| *seq == i as u64 && *line == big[i]));
        assert_eq!(writer.reader().records(state.id, state.version, 299).unwrap().len(), 1);
    }

    #[test]
    fn replace_starts_a_new_version_and_drops_the_old_one() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let first = writer
            .append(KEY, FileRole::Main, &cursor(1), &["{\"a\":1}".into(), "{\"b\":2}".into()], 1)
            .unwrap();
        let second = writer.replace(KEY, FileRole::Main, &cursor(3), &["{\"c\":3}".into()], 1).unwrap();
        assert_eq!(second.version, first.version + 1);
        assert_eq!(
            writer.reader().records(second.id, second.version, 0).unwrap(),
            [(0, "{\"c\":3}".to_owned())]
        );
        assert!(writer.reader().records(first.id, first.version, 0).unwrap().is_empty());
    }

    /// A read that fails after some records were pushed, even past full blocks, must leave the
    /// archive as it was: the archive may hold the only copy of records the source no longer has.
    #[test]
    fn an_unfinished_write_keeps_the_archived_version() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let kept = writer
            .append(KEY, FileRole::Main, &cursor(1), &["{\"a\":1}".into(), "{\"b\":2}".into()], 1)
            .unwrap();
        let big = format!("{{\"pad\":\"{}\"}}", "x".repeat(4000));
        for write in [RecordsWrite::Append, RecordsWrite::Replace] {
            let mut records = writer.write_records(KEY, FileRole::Main, write).unwrap();
            for _ in 0..100 {
                records.push(&big).unwrap();
            }
            drop(records);
            assert_eq!(writer.reader().file(KEY).unwrap().as_ref(), Some(&kept), "{write:?}");
            assert_eq!(
                writer.reader().records(kept.id, kept.version, 0).unwrap(),
                [(0, "{\"a\":1}".to_owned()), (1, "{\"b\":2}".to_owned())],
                "{write:?}"
            );
        }

        let new = FileKey { agent: "claude-code", path: "/new.jsonl" };
        let mut records = writer.write_records(new, FileRole::Main, RecordsWrite::Append).unwrap();
        records.push(&big).unwrap();
        drop(records);
        assert_eq!(writer.reader().file(new).unwrap(), None);

        let blocks: i64 = writer.conn().query_row("SELECT count(*) FROM block", [], |r| r.get(0)).unwrap();
        assert_eq!(blocks, 1, "only the kept version's block remains");
        drop(writer);
        dir.close().unwrap();
    }
}
