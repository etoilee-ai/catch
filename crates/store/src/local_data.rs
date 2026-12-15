//! Local storage and explicit, profile-wide deletion under the writer lock.
use crate::{ARCHIVE, INDEX, Reader, Result, Writer, backup};
use std::{fs, io, path::Path};

pub struct Storage {
    pub projects: u32,
    pub sessions: u32,
    pub archive: u64,
    pub index: u64,
    pub backups: u32,
    pub copies: u64,
    pub damaged: bool,
}

fn db_bytes(data: &Path, file: &str) -> Result<u64> {
    let mut bytes = 0;
    for suffix in ["", "-wal", "-shm", "-journal"] {
        match fs::symlink_metadata(data.join(format!("{file}{suffix}"))) {
            Ok(meta) if meta.is_file() => bytes += meta.len(),
            Ok(_) => return Err(io::Error::other("unexpected database file").into()),
            Err(e) if e.kind() == io::ErrorKind::NotFound && !suffix.is_empty() => (),
            Err(e) => return Err(e.into()),
        }
    }
    Ok(bytes)
}

impl Reader {
    /// Count only conversations the user can see. Removal also covers attached context.
    pub fn conversations_under(&self, dir: &str) -> Result<usize> {
        Ok(crate::purge::sessions_under(&self.conn, dir, true)?.len())
    }

    pub fn sessions_for_exclusion(&self, dir: &str) -> Result<Vec<(String, String)>> {
        Ok(crate::purge::sessions_under(&self.conn, dir, false)?
            .into_iter()
            .map(|(a, s, _)| (a, s))
            .collect())
    }

    pub fn collection_paused(&self) -> Result<bool> {
        Ok(self
            .conn
            .query_row("SELECT EXISTS(SELECT 1 FROM settings.collection_paused)", [], |r| r.get(0))?)
    }

    pub fn storage(&self, data: &Path) -> Result<Storage> {
        let (projects, sessions) = self.conn.query_row(
            "SELECT COUNT(DISTINCT NULLIF(NULLIF(project_id,''),?1)), COUNT(*) FROM idx.visible_session",
            [catch_domain::PENDING_PROJECT_ID],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let (backups, bytes) = backup::inspect_copies(&data.join(backup::BACKUPS), false)?;
        let (damaged, extra) = backup::inspect_copies(&data.join(backup::DAMAGED), false)?;
        Ok(Storage {
            projects,
            sessions,
            archive: db_bytes(data, ARCHIVE)?,
            index: db_bytes(data, INDEX)?,
            backups,
            copies: bytes + extra,
            damaged: damaged > 0,
        })
    }

    /// Identity and revision of each source covered by a cleanup confirmation.
    pub fn cleanup_revision(&self) -> Result<String> {
        let mut stmt =
            self.conn.prepare("SELECT id,path,version,record_count FROM source_file ORDER BY id")?;
        let mut rows = stmt.query([])?;
        let mut digest = String::new();
        while let Some(row) = rows.next()? {
            use std::fmt::Write;
            let _ = writeln!(
                digest,
                "{:?}",
                (
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?
                )
            );
        }
        Ok(digest)
    }

    fn ensure_idle(&self) -> Result<()> {
        if self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM settings.chat_run WHERE ended_at IS NULL)",
            [],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(io::Error::other("a conversation is still running").into());
        }
        Ok(())
    }
}

impl Writer {
    pub fn set_collection_paused(&mut self, paused: bool) -> Result<()> {
        let sql = if paused {
            "INSERT OR IGNORE INTO settings.collection_paused VALUES (1)"
        } else {
            "DELETE FROM settings.collection_paused"
        };
        self.conn().execute(sql, [])?;
        Ok(())
    }

    /// Commit the deletion and mark its logs for cleanup. The caller must finish the
    /// confirmed file cleanup before checking for readers with finish_purge.
    pub fn clear_conversations(&mut self) -> Result<()> {
        self.reader().ensure_idle()?;
        self.set_collection_paused(true)?;
        self.discard_backups_and_damaged()?;
        let tx = self.conn_mut().transaction()?;
        // Keep source exclusions, project preferences, first run and the user's other settings.
        tx.execute_batch(
            "
            DELETE FROM settings.chat_run;
            DELETE FROM settings.session_project;
            DELETE FROM settings.prompt_choice;
            DELETE FROM idx.input_provenance;
            DELETE FROM idx.document_body;
            DELETE FROM idx.document_body_fts;
            DELETE FROM idx.session_content_requirement;
            DELETE FROM idx.prompt_choice_alias;
            DELETE FROM idx.image_prompt;
            DELETE FROM idx.carried_context;
            DELETE FROM idx.session_title;
            UPDATE idx.input_receipt_progress SET revision = 0;
            DELETE FROM idx.file_progress;
            DELETE FROM idx.session;
            DELETE FROM idx.message;
            DELETE FROM idx.tool_call;
            DELETE FROM idx.file_write;
            DELETE FROM idx.file_move;
            DELETE FROM idx.unknown_record;
            DELETE FROM idx.relay;
            INSERT INTO idx.prompt_fts(prompt_fts) VALUES('delete-all');
            INSERT INTO idx.message_fts(message_fts) VALUES('delete-all');
            INSERT INTO idx.child_prompt_fts(child_prompt_fts) VALUES('delete-all');
            DELETE FROM idx.search_cleanup;
            DELETE FROM discovered_document;
            DELETE FROM complete_read;
            DELETE FROM pending_observation_grouping;
            DELETE FROM remote_pending;
            DELETE FROM pending_project_identity;
            DELETE FROM input_receipt;
            DELETE FROM source_quarantine;
            DELETE FROM document_quarantine;
            DELETE FROM block;
            DELETE FROM source_file;
            DELETE FROM observation;
            DELETE FROM source_session_title;
            INSERT OR IGNORE INTO pending_log_cleanup VALUES (1);",
        )?;
        tx.commit()?;
        for db in ["main", "idx", "settings"] {
            self.conn().execute_batch(&format!("VACUUM {db}"))?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn storage_counts_only_visible_conversations_and_their_projects() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        writer.conn().execute_batch(
            "INSERT INTO idx.session (agent,session_id,project_id) VALUES ('a','one','p'), ('a','two','q');
             UPDATE idx.session SET cwd = '/work/shared';
             INSERT INTO idx.session_content_requirement VALUES (1,'a','one');",
        ).unwrap();
        let totals = writer.reader().storage(dir.path()).unwrap();
        assert_eq!((totals.projects, totals.sessions), (1, 1));
        assert_eq!(writer.reader().conversations_under("/work").unwrap(), 1);
        assert_eq!(writer.reader().sessions_for_exclusion("/work").unwrap().len(), 2);
        assert_eq!(writer.purge_under("/work").unwrap(), 1);
        assert!(writer.reader().sessions_for_exclusion("/work").unwrap().is_empty());
    }

    #[test]
    fn a_held_settings_snapshot_keeps_full_cleanup_pending() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        writer.conn().busy_timeout(std::time::Duration::ZERO).unwrap();
        let reader = rusqlite::Connection::open(dir.path().join(crate::SETTINGS)).unwrap();
        reader.execute_batch("BEGIN; SELECT count(*) FROM collection_paused;").unwrap();
        writer.clear_conversations().unwrap();
        assert!(!writer.finish_purge().unwrap());
        reader.execute_batch("COMMIT").unwrap();
        assert!(writer.finish_purge().unwrap());
        assert_eq!(fs::metadata(dir.path().join("settings.db-wal")).unwrap().len(), 0);
    }
}
