//! Rebuildable, local-only text extracted from currently visible artifacts.
use std::collections::{HashMap, HashSet};

use rusqlite::{OptionalExtension, params};

use crate::{Reader, Result, Writer, fts};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DocumentVersion {
    pub size: i64,
    pub modified_secs: i64,
    pub modified_nanos: u32,
    pub index_version: u32,
}

impl Reader {
    pub fn document_versions(&self) -> Result<HashMap<String, DocumentVersion>> {
        let mut stmt = self.conn.prepare(
            "SELECT path, size, modified_secs, modified_nanos, index_version FROM idx.document_body",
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

    /// Return paths only: callers enforce their current visibility, read policy and result limit
    /// before fetching any potentially large body for highlighting.
    pub fn document_body_matches(&self, query: &str) -> Result<Vec<String>> {
        let Some(expression) = fts::match_expression(query) else { return Ok(Vec::new()) };
        let mut stmt = self.conn.prepare(
            "SELECT b.path FROM idx.document_body_fts f JOIN idx.document_body b ON b.id = f.rowid
             WHERE document_body_fts MATCH ?1",
        )?;
        Ok(stmt.query_map([expression], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?)
    }

    pub fn document_body_excerpt(&self, path: &str, query: &str) -> Result<Option<fts::Excerpt>> {
        let Some(expression) = fts::match_expression(query) else { return Ok(None) };
        let found = self
            .conn
            .query_row(
                "SELECT original, highlight(document_body_fts, 0, char(1), char(2)),
                highlight(document_body_fts, 1, char(1), char(2))
             FROM idx.document_body_fts WHERE rowid = (SELECT id FROM idx.document_body WHERE path = ?1)
                AND document_body_fts MATCH ?2",
                params![path, expression],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?)),
            )
            .optional()?;
        Ok(found.map(|(text, pairs, chars)| fts::marked_excerpt(&text, &pairs, &chars)))
    }
}

impl Writer {
    /// The engine admits paths and checks the observed version before calling this. `None`
    /// remembers a bounded conversion failure, so unchanged encrypted/oversized files are skipped.
    pub fn put_document_body(
        &mut self,
        path: &str,
        version: &DocumentVersion,
        text: Option<&str>,
    ) -> Result<()> {
        let tx = self.conn_mut().transaction()?;
        let id: i64 = tx.query_row(
            "INSERT INTO idx.document_body(path, size, modified_secs, modified_nanos, index_version)
             VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(path) DO UPDATE SET size = excluded.size,
             modified_secs = excluded.modified_secs, modified_nanos = excluded.modified_nanos,
             index_version = excluded.index_version RETURNING id",
            params![path, version.size, version.modified_secs, version.modified_nanos, version.index_version],
            |row| row.get(0),
        )?;
        tx.execute("DELETE FROM idx.document_body_fts WHERE rowid = ?1", [id])?;
        if let Some(text) = text {
            tx.execute(
                "INSERT INTO idx.document_body_fts(rowid, pairs, chars, original) VALUES (?1, ?2, ?3, ?4)",
                params![id, fts::pairs_text(text).text, fts::chars_text(text).text, text],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn remove_document_body(&mut self, path: &str) -> Result<()> {
        self.conn().execute("DELETE FROM idx.document_body WHERE path = ?1", [path])?;
        Ok(())
    }

    /// Also called after edits: a completed worker must never resurrect a hidden or excluded body.
    pub fn retain_document_bodies(&mut self, paths: &HashSet<String>) -> Result<()> {
        let remove: Vec<_> =
            self.reader().document_versions()?.into_keys().filter(|p| !paths.contains(p)).collect();
        if remove.is_empty() {
            return Ok(());
        }
        let tx = self.conn_mut().transaction()?;
        for path in remove {
            tx.execute("DELETE FROM idx.document_body WHERE path = ?1", [path])?;
        }
        tx.commit()?;
        Ok(())
    }
}
