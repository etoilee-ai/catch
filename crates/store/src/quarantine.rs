//! Remember offending source versions without storing their contents or panic payloads.

use std::collections::HashMap;

use catch_domain::QuarantineReason;

use rusqlite::{OptionalExtension as _, params};

use crate::{DocumentVersion, FileKey, Reader, Result, StoreError, Writer};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuarantineStage {
    Source,
    Archive,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::tests::{index, record};
    use catch_domain::{Event, FileRole};

    #[test]
    fn moving_a_file_preserves_archived_failure_but_retries_the_new_source_location() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        index(&mut writer, "/old", FileRole::Main, &[record(1, Event::Prompt { text: "retained".into() })]);
        let old = FileKey { agent: "claude-code", path: "/old" };
        let new = FileKey { agent: "claude-code", path: "/new" };
        for stage in [QuarantineStage::Source, QuarantineStage::Archive] {
            writer.quarantine_file(old, stage, "1", QuarantineReason::ParserPanic).unwrap();
        }
        assert!(writer.move_file(old.agent, old.path, new.path).unwrap());
        assert!(writer.reader().file_quarantine(old, QuarantineStage::Archive).unwrap().is_none());
        assert!(writer.reader().file_quarantine(new, QuarantineStage::Source).unwrap().is_none());
        assert!(writer.reader().file_quarantine(new, QuarantineStage::Archive).unwrap().is_some());
        writer.retry_quarantined_files().unwrap();
        assert!(writer.reader().file_quarantine(new, QuarantineStage::Archive).unwrap().is_none());
        assert_eq!(writer.reader().file(new).unwrap().unwrap().record_count, 1);
    }

    #[test]
    fn excluding_a_directory_forgets_the_isolated_documents_under_it() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let version = DocumentVersion { size: 1, modified_secs: 1, modified_nanos: 0, index_version: 1 };
        writer.quarantine_document("/work/private/report.pdf", &version).unwrap();
        writer.quarantine_document("/work/kept/report.pdf", &version).unwrap();
        writer.purge_under("/work/private").unwrap();
        let left: Vec<_> = writer.reader().quarantined_documents().unwrap().into_keys().collect();
        assert_eq!(left, ["/work/kept/report.pdf"]);
        // The deleted path can still sit in the archive's log until the purge's cleanup empties it.
        let pending: bool = writer
            .conn()
            .query_row("SELECT count(*) > 0 FROM pending_log_cleanup", [], |row| row.get(0))
            .unwrap();
        assert!(pending);
    }

    #[test]
    fn quarantine_storage_failures_propagate_as_global_store_errors() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let pages: i64 = writer.conn().query_row("PRAGMA main.page_count", [], |row| row.get(0)).unwrap();
        writer.conn().pragma_update(None, "max_page_count", pages).unwrap();
        let key = FileKey { agent: "test", path: "/bad" };
        let error = writer
            .quarantine_file(
                key,
                QuarantineStage::Source,
                &"x".repeat(100_000),
                QuarantineReason::ReaderPanic,
            )
            .unwrap_err();
        assert!(
            matches!(&error, StoreError::Sqlite(rusqlite::Error::SqliteFailure(error, _)) if error.code == rusqlite::ErrorCode::DiskFull)
        );
        assert!(error.retryable());
        assert!(writer.reader().file_quarantine(key, QuarantineStage::Source).unwrap().is_none());
    }

    #[test]
    fn newer_failed_generations_replace_old_reasons_instead_of_accumulating() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let key = FileKey { agent: "test", path: "/bad" };
        for generation in 0..10 {
            writer
                .quarantine_file(
                    key,
                    QuarantineStage::Source,
                    &generation.to_string(),
                    QuarantineReason::InvalidData,
                )
                .unwrap();
        }
        let rows: u32 =
            writer.conn().query_row("SELECT count(*) FROM source_quarantine", [], |row| row.get(0)).unwrap();
        assert_eq!(rows, 1);
        drop(writer);
        assert_eq!(
            Reader::open(dir.path()).unwrap().file_quarantine(key, QuarantineStage::Source).unwrap().unwrap(),
            FileQuarantine { generation: "9".into(), reason: QuarantineReason::InvalidData }
        );
    }
}

impl QuarantineStage {
    fn code(self) -> &'static str {
        match self {
            Self::Source => "source",
            Self::Archive => "archive",
        }
    }
}

fn reason_code(reason: QuarantineReason) -> &'static str {
    match reason {
        QuarantineReason::ReaderPanic => "reader_panic",
        QuarantineReason::ParserPanic => "parser_panic",
        QuarantineReason::InvalidData => "invalid_data",
        QuarantineReason::UnexpectedEof => "unexpected_eof",
        QuarantineReason::Crashed => "crashed",
    }
}

fn reason_from_code(code: &str) -> Result<QuarantineReason> {
    match code {
        "reader_panic" => Ok(QuarantineReason::ReaderPanic),
        "parser_panic" => Ok(QuarantineReason::ParserPanic),
        "invalid_data" => Ok(QuarantineReason::InvalidData),
        "unexpected_eof" => Ok(QuarantineReason::UnexpectedEof),
        "crashed" => Ok(QuarantineReason::Crashed),
        _ => Err(StoreError::Corrupt("unknown quarantine reason".into())),
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileQuarantine {
    pub generation: String,
    pub reason: QuarantineReason,
}

impl Reader {
    pub fn file_quarantine(
        &self,
        key: FileKey<'_>,
        stage: QuarantineStage,
    ) -> Result<Option<FileQuarantine>> {
        let row: Option<(String, String)> = self.conn.query_row(
            "SELECT generation, reason FROM source_quarantine WHERE agent = ?1 AND path = ?2 AND stage = ?3",
            params![key.agent, key.path, stage.code()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        ).optional()?;
        row.map(|(generation, reason)| Ok(FileQuarantine { generation, reason: reason_from_code(&reason)? }))
            .transpose()
    }

    /// The document versions isolated from text extraction, by path.
    pub fn quarantined_documents(&self) -> Result<HashMap<String, DocumentVersion>> {
        let mut stmt = self.conn.prepare(
            "SELECT path, size, modified_secs, modified_nanos, index_version FROM document_quarantine",
        )?;
        Ok(stmt
            .query_map([], |row| {
                Ok((
                    row.get(0)?,
                    DocumentVersion {
                        size: row.get(1)?,
                        modified_secs: row.get(2)?,
                        modified_nanos: row.get(3)?,
                        index_version: row.get(4)?,
                    },
                ))
            })?
            .collect::<rusqlite::Result<_>>()?)
    }
}

impl Writer {
    pub fn quarantine_file(
        &mut self,
        key: FileKey<'_>,
        stage: QuarantineStage,
        generation: &str,
        reason: QuarantineReason,
    ) -> Result<()> {
        self.conn().execute(
            "INSERT INTO source_quarantine (agent, path, stage, generation, reason) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(agent, path, stage) DO UPDATE SET generation = excluded.generation, reason = excluded.reason",
            params![key.agent, key.path, stage.code(), generation, reason_code(reason)],
        )?;
        Ok(())
    }

    pub fn clear_file_quarantine(&mut self, key: FileKey<'_>, stage: QuarantineStage) -> Result<()> {
        self.conn().execute(
            "DELETE FROM source_quarantine WHERE agent = ?1 AND path = ?2 AND stage = ?3",
            params![key.agent, key.path, stage.code()],
        )?;
        Ok(())
    }

    /// Isolates one version of a document from text extraction. Text indexed from an earlier
    /// version goes with it, so search never shows what the file no longer says.
    pub fn quarantine_document(&mut self, path: &str, version: &DocumentVersion) -> Result<()> {
        let tx = self.conn_mut().transaction()?;
        tx.execute(
            "INSERT INTO document_quarantine (path, size, modified_secs, modified_nanos, index_version)
             VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(path) DO UPDATE SET size = excluded.size,
             modified_secs = excluded.modified_secs, modified_nanos = excluded.modified_nanos,
             index_version = excluded.index_version",
            params![path, version.size, version.modified_secs, version.modified_nanos, version.index_version],
        )?;
        tx.execute("DELETE FROM idx.document_body WHERE path = ?1", [path])?;
        tx.commit()?;
        Ok(())
    }

    /// The document changed or went since its version was isolated.
    pub fn release_document(&mut self, path: &str) -> Result<()> {
        self.conn().execute("DELETE FROM document_quarantine WHERE path = ?1", [path])?;
        Ok(())
    }

    /// Explicit user retry changes no records, cursors, exclusions or index progress.
    pub fn retry_quarantined_files(&mut self) -> Result<()> {
        let tx = self.conn_mut().transaction()?;
        tx.execute("DELETE FROM source_quarantine", [])?;
        tx.execute("DELETE FROM document_quarantine", [])?;
        tx.commit()?;
        Ok(())
    }
}
