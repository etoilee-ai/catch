//! Keeping nothing of conversations in an excluded directory (PRD NFR-09, ADR-0001 §11). Their
//! records are refused before they are archived or indexed, and excluding a directory deletes
//! what is already held of it. Both files keep `secure_delete` on, so freed pages are overwritten.

use rusqlite::{Connection, Transaction, params};

use crate::paths::is_under;
use crate::{Reader, Result, Writer};

impl Reader {
    /// The excluded directory a conversation belongs to, if any: the one it was deleted for, or
    /// the one its working directory lies in. That is the session's working directory as indexed,
    /// or else `cwd`, what the records about to be stored say.
    pub fn exclusion(
        &self,
        agent: &str,
        session_id: Option<&str>,
        cwd: Option<&str>,
    ) -> Result<Option<String>> {
        exclusion(&self.conn, agent, session_id, cwd)
    }
}

/// The conversations that belong to `dir`: those whose working directory lies there, or that were
/// deleted for `dir` before, since a sub-agent's thread added later has no working directory.
pub(super) fn sessions_under(
    conn: &Connection,
    dir: &str,
    visible: bool,
) -> Result<Vec<(String, String, Option<String>)>> {
    let source = if visible { "idx.visible_session" } else { "idx.session" };
    let mut stmt = conn.prepare(&format!(
        "SELECT agent, session_id, cwd, (agent, session_id) IN
           (SELECT agent, session_id FROM excluded_session WHERE excluded_by = ?1)
         FROM {source}"
    ))?;
    let rows = stmt.query_map([dir], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))?;
    let mut sessions = Vec::new();
    for row in rows {
        let (agent, session_id, cwd, deleted_before): (_, _, Option<String>, bool) = row?;
        if deleted_before || cwd.as_deref().is_some_and(|cwd| is_under(cwd, dir)) {
            sessions.push((agent, session_id, cwd));
        }
    }
    Ok(sessions)
}

impl Writer {
    /// Deletes the conversations that ran in `dir` or below it from the archive and the index,
    /// and marks their files so later records are not stored while the cursor keeps following
    /// them. Returns the visible conversation count. [`Writer::finish_purge`] removes what
    /// the deletion leaves behind; it is called once after all of a sync's purges, since it can
    /// wait for readers.
    pub fn purge_under(&mut self, dir: &str) -> Result<usize> {
        let tx = self.conn_mut().transaction()?;
        start(&tx)?;
        crate::input_receipts::purge(&tx, &[dir], false)?;
        let sessions = sessions_under(&tx, dir, false)?;
        {
            let mut insert = tx.prepare("INSERT INTO temp.purged_session VALUES (?1, ?2, ?3)")?;
            for session in &sessions {
                insert.execute(params![session.0, session.1, session.2])?;
            }
        }
        crate::documents::purge_documents(&tx, dir)?;
        if sessions.is_empty() {
            tx.commit()?;
            return Ok(0);
        }
        let visible: i64 = tx.query_row(
            "SELECT count(*) FROM temp.purged_session JOIN idx.visible_session USING(agent, session_id)",
            [],
            |row| row.get(0),
        )?;
        delete_purged(&tx, dir)?;
        tx.commit()?;
        Ok(usize::try_from(visible).unwrap_or(usize::MAX))
    }

    /// Removes what a purge leaves behind and says whether that is done. Merging the search index
    /// drops the deleted messages' terms, which deletion alone only marks; checkpoints move every
    /// page into the database files and empty the logs, so no earlier copy of a deleted page stays
    /// in one. A reader can keep a log from being emptied, so every sync tries again until done;
    /// the search index, whose merge takes time, is merged once per purge. Either record calls
    /// for emptying all logs, since the databases can survive a power loss separately.
    pub fn finish_purge(&mut self) -> Result<bool> {
        let pending = |conn: &rusqlite::Connection, table: &str| -> Result<bool> {
            Ok(conn.query_row(&format!("SELECT count(*) > 0 FROM {table}"), [], |row| row.get(0))?)
        };
        let merge = pending(self.conn(), "idx.search_cleanup")?;
        if merge {
            // The logs are emptied after the merge, possibly at a later sync, so that is recorded
            // first in case the archive's own record was lost. It is made durable before the
            // merge commits: with synchronous=NORMAL a power loss could otherwise keep the merge
            // and lose this record.
            self.conn().execute_batch("PRAGMA main.synchronous = FULL")?;
            let recorded =
                self.conn().execute("INSERT OR IGNORE INTO pending_log_cleanup (id) VALUES (1)", []);
            // Restored whether or not the record was written, so later writes stay cheap.
            self.conn().execute_batch("PRAGMA main.synchronous = NORMAL")?;
            recorded?;
            let tx = self.conn_mut().transaction()?;
            tx.execute_batch(
                "INSERT INTO idx.prompt_fts (prompt_fts) VALUES ('optimize');
                 INSERT INTO idx.child_prompt_fts (child_prompt_fts) VALUES ('optimize');
                 INSERT INTO idx.message_fts (message_fts) VALUES ('optimize');
                 DELETE FROM idx.search_cleanup;",
            )?;
            tx.commit()?;
        }
        if !pending(self.conn(), "pending_log_cleanup")? {
            return Ok(true);
        }
        let mut done = true;
        for schema in ["idx", "settings", "main"] {
            // The first column is 1 when a reader kept the checkpoint from finishing.
            let busy: i64 =
                self.conn()
                    .query_row(&format!("PRAGMA {schema}.wal_checkpoint(TRUNCATE)"), [], |row| row.get(0))?;
            done &= busy == 0;
        }
        if done {
            // This writes only the one page of this table to the emptied log.
            self.conn().execute("DELETE FROM pending_log_cleanup", [])?;
        }
        Ok(done)
    }
}

pub(crate) fn exclusion(
    conn: &Connection,
    agent: &str,
    session_id: Option<&str>,
    cwd: Option<&str>,
) -> Result<Option<String>> {
    let mut indexed_cwd = None;
    if let Some(session_id) = session_id {
        let (deleted_for, indexed): (Option<String>, Option<String>) = conn.query_row(
            "SELECT (SELECT excluded_by FROM excluded_session WHERE agent = ?1 AND session_id = ?2),
                    (SELECT cwd FROM idx.session WHERE agent = ?1 AND session_id = ?2)",
            params![agent, session_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if deleted_for.is_some() {
            return Ok(deleted_for);
        }
        indexed_cwd = indexed;
    }
    let Some(cwd) = indexed_cwd.as_deref().or(cwd) else {
        return Ok(None);
    };
    let mut stmt = conn.prepare("SELECT path FROM settings.excluded_dir")?;
    for dir in stmt.query_map([], |row| row.get::<_, String>(0))? {
        let dir = dir?;
        if is_under(cwd, &dir) {
            return Ok(Some(dir));
        }
    }
    Ok(None)
}

/// Deletes what is held of file `file_id` and of its conversation, which belongs to excluded
/// directory `dir`, and marks both so their later records are refused.
pub(crate) fn exclude(
    tx: &Transaction<'_>,
    file_id: i64,
    agent: &str,
    session_id: Option<&str>,
    dir: &str,
) -> Result<()> {
    start(tx)?;
    tx.execute("INSERT INTO temp.purged_file (id) VALUES (?1)", [file_id])?;
    if let Some(session_id) = session_id {
        tx.execute(
            "INSERT INTO temp.purged_session
             SELECT ?1, ?2, (SELECT cwd FROM idx.session WHERE agent = ?1 AND session_id = ?2)",
            params![agent, session_id],
        )?;
    }
    delete_purged(tx, dir)
}

fn start(tx: &Transaction<'_>) -> Result<()> {
    tx.execute_batch(
        "CREATE TEMP TABLE IF NOT EXISTS purged_session (agent TEXT, session_id TEXT, cwd TEXT);
         CREATE TEMP TABLE IF NOT EXISTS purged_file (id INTEGER PRIMARY KEY);
         DELETE FROM temp.purged_session; DELETE FROM temp.purged_file;",
    )?;
    Ok(())
}

/// Deletes what the archive and the index hold of the conversations in `temp.purged_session` and
/// of the files in `temp.purged_file`, and marks both as excluded by `dir`. The cleanup recorded
/// for [`Writer::finish_purge`] is only what the deletion calls for: the search index is merged
/// when messages were deleted from it, and the logs are emptied when anything was deleted.
fn delete_purged(tx: &Transaction<'_>, dir: &str) -> Result<()> {
    tx.execute(
        "INSERT OR IGNORE INTO temp.purged_file SELECT p.file_id FROM idx.file_progress p
           JOIN source_file f ON f.id = p.file_id
           JOIN temp.purged_session s ON s.agent = f.agent AND s.session_id = p.session_id",
        [],
    )?;
    let mut terms = 0;
    for fts in ["prompt_fts", "child_prompt_fts", "message_fts"] {
        terms += tx.execute(
            &format!(
                "DELETE FROM idx.{fts} WHERE rowid IN (SELECT id FROM idx.message WHERE file_id IN temp.purged_file)"
            ),
            [],
        )?;
    }
    let mut deleted = terms;
    for delete in [
        "DELETE FROM idx.message WHERE file_id IN temp.purged_file",
        "DELETE FROM idx.image_prompt WHERE file_id IN temp.purged_file",
        "DELETE FROM idx.input_provenance WHERE file_id IN temp.purged_file",
        "DELETE FROM idx.prompt_choice_alias WHERE file_id IN temp.purged_file",
        "DELETE FROM idx.tool_call WHERE file_id IN temp.purged_file",
        "DELETE FROM idx.file_write WHERE file_id IN temp.purged_file",
        "DELETE FROM idx.file_move WHERE file_id IN temp.purged_file",
        "DELETE FROM idx.relay WHERE file_id IN temp.purged_file",
        "DELETE FROM idx.carried_context WHERE file_id IN temp.purged_file",
        "DELETE FROM idx.session_title WHERE file_id IN temp.purged_file",
        "DELETE FROM idx.session_content_requirement WHERE file_id IN temp.purged_file",
        "DELETE FROM idx.unknown_record WHERE file_id IN temp.purged_file",
        "DELETE FROM idx.file_progress WHERE file_id IN temp.purged_file",
        "DELETE FROM discovered_document WHERE (agent, session_id) IN (SELECT agent, session_id FROM temp.purged_session)",
        "DELETE FROM source_session_title WHERE (agent, session_id) IN (SELECT agent, session_id FROM temp.purged_session)",
        "DELETE FROM input_receipt WHERE (agent, session_id) IN (SELECT agent, session_id FROM temp.purged_session)",
        "DELETE FROM idx.session WHERE (agent, session_id) IN (SELECT agent, session_id FROM temp.purged_session)",
        "DELETE FROM block WHERE file_id IN temp.purged_file",
        "DELETE FROM source_quarantine WHERE (agent, path) IN
           (SELECT agent, path FROM source_file WHERE id IN temp.purged_file)",
        "DELETE FROM pending_observation_grouping WHERE cwd IN (SELECT cwd FROM temp.purged_session)",
        "DELETE FROM remote_pending WHERE cwd IN (SELECT cwd FROM temp.purged_session)",
        "DELETE FROM observation WHERE cwd IN (SELECT cwd FROM temp.purged_session)",
    ] {
        deleted += tx.execute(delete, [])?;
    }
    tx.execute(
        "UPDATE source_file SET record_count = 0, excluded_by = ?1 WHERE id IN temp.purged_file",
        params![dir],
    )?;
    tx.execute(
        "INSERT OR IGNORE INTO excluded_session SELECT agent, session_id, ?1 FROM temp.purged_session",
        params![dir],
    )?;
    // Each record sits in the database whose change it waits for: the two files do not commit
    // together, and either one alone is finished or purged again by a later sync.
    if terms > 0 {
        tx.execute("INSERT OR IGNORE INTO idx.search_cleanup (id) VALUES (1)", [])?;
    }
    if deleted > 0 {
        tx.execute("INSERT OR IGNORE INTO pending_log_cleanup (id) VALUES (1)", [])?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use catch_domain::{Cursor, Event, FileRole, Fingerprint, ParsedRecord, WriteAction};

    use crate::{FileKey, Writer};

    fn cursor(offset: u64) -> Cursor {
        Cursor {
            offset,
            fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
            size: offset,
            modified: 0,
            compressed: false,
        }
    }

    /// Archives and indexes one conversation file whose single prompt ran in `cwd` and had a file
    /// there moved.
    fn conversation(writer: &mut Writer, path: &str, session_id: &str, cwd: &str, prompt: &str) {
        let key = FileKey { agent: "claude-code", path };
        writer.append(key, FileRole::Main, &cursor(1), &[prompt.to_owned()], 1).unwrap();
        let (from, to) = (format!("{cwd}/old.rs"), format!("{cwd}/new.rs"));
        let record = ParsedRecord {
            session_id: Some(session_id.into()),
            at: Some(1),
            cwd: Some(cwd.into()),
            events: vec![
                Event::Prompt { text: prompt.into() },
                Event::FileWritten { path: to.clone(), action: WriteAction::Created },
                Event::FileMoved { from, to },
            ],
            ..Default::default()
        };
        for work in writer.reader().pending_index_work().unwrap() {
            writer.apply_index(&work, &[(0, record.clone())], 1).unwrap();
        }
    }

    #[test]
    fn a_purged_conversation_leaves_nothing_and_its_file_stores_no_more() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        conversation(&mut writer, "/a.jsonl", "a", "/w/secret/app", "secret plans");
        conversation(&mut writer, "/b.jsonl", "b", "/w/secret-other", "other plans");
        assert_eq!(writer.purge_under("/w/secret").unwrap(), 1);
        assert_eq!(writer.purge_under("/w/secret").unwrap(), 0);

        let reader = writer.reader();
        assert!(reader.search("secret", 10).unwrap().is_empty());
        assert_eq!(reader.search("other", 10).unwrap().len(), 1);
        assert!(reader.find_conversations("secret", 10, str::to_owned).unwrap().is_empty());
        // The search indexes hold no row of the deleted messages, not only none still joined.
        for fts in ["prompt_fts", "child_prompt_fts", "message_fts"] {
            let sql = format!("SELECT count(*) FROM idx.{fts} WHERE {fts} MATCH 'secret'");
            assert_eq!(writer.conn().query_row(&sql, [], |row| row.get::<_, i64>(0)).unwrap(), 0, "{fts}");
        }
        let file = reader.file(FileKey { agent: "claude-code", path: "/a.jsonl" }).unwrap().unwrap();
        assert!(file.excluded);
        assert_eq!(file.record_count, 0);
        assert!(reader.records(file.id, file.version, 0).unwrap().is_empty());
        assert_eq!(per_file_rows(&writer, file.id), Vec::<(String, i64)>::new());
        let other = reader.file(FileKey { agent: "claude-code", path: "/b.jsonl" }).unwrap().unwrap();
        assert!(per_file_rows(&writer, other.id).contains(&("file_move".to_owned(), 1)));

        let key = FileKey { agent: "claude-code", path: "/a.jsonl" };
        let later = writer.append(key, FileRole::Main, &cursor(2), &["more secret plans".into()], 1).unwrap();
        assert_eq!((later.record_count, later.cursor.offset), (0, 2));
        let rewritten = writer.replace(key, FileRole::Main, &cursor(3), &["rewritten".into()], 1).unwrap();
        assert_eq!(rewritten.record_count, 0);
        assert!(writer.reader().pending_index_work().unwrap().is_empty());

        // A sub-agent's thread the conversation gains later has no working directory; it is
        // refused by its conversation when it is indexed.
        let sub = FileKey { agent: "claude-code", path: "/a/subagents/agent-1.jsonl" };
        writer.append(sub, FileRole::Sidechain, &cursor(1), &["{}".into()], 1).unwrap();
        let record = ParsedRecord {
            session_id: Some("a".into()),
            events: vec![Event::Reply { text: "secret subtask".into() }],
            ..Default::default()
        };
        for work in writer.reader().pending_index_work().unwrap() {
            writer.apply_index(&work, &[(0, record.clone())], 1).unwrap();
        }
        let sub_file = writer.reader().file(sub).unwrap().unwrap();
        assert!(sub_file.excluded);
        assert!(writer.reader().records(sub_file.id, sub_file.version, 0).unwrap().is_empty());
        assert_eq!(writer.purge_under("/w/secret").unwrap(), 0, "nothing of it was indexed");

        writer.include_dir("/w/secret").unwrap();
        assert!(writer.reader().file(key).unwrap().is_none(), "the next sync reads the file anew");
    }

    /// The index tables that hold rows of the file, with how many each holds: every table kept per
    /// conversation file, so one added later is checked too.
    fn per_file_rows(writer: &Writer, file_id: i64) -> Vec<(String, i64)> {
        let conn = writer.conn();
        let tables: Vec<String> = conn
            .prepare(
                "SELECT m.name FROM idx.sqlite_master m WHERE m.type = 'table'
                   AND EXISTS (SELECT 1 FROM pragma_table_info(m.name, 'idx') c WHERE c.name = 'file_id')",
            )
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert!(tables.iter().any(|table| table == "file_move"), "{tables:?}");
        tables
            .into_iter()
            .map(|table| {
                let sql = format!("SELECT count(*) FROM idx.{table} WHERE file_id = ?1");
                let rows: i64 = conn.query_row(&sql, [file_id], |row| row.get(0)).unwrap();
                (table, rows)
            })
            .filter(|(_, rows)| *rows > 0)
            .collect()
    }

    fn pending(writer: &Writer, table: &str) -> i64 {
        writer.conn().query_row(&format!("SELECT count(*) FROM {table}"), [], |row| row.get(0)).unwrap()
    }

    #[test]
    fn a_conversation_in_an_excluded_directory_is_refused_before_it_is_shown() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        writer.exclude_dir("/w/secret", 0).unwrap();
        let reader = crate::Reader::open(dir.path()).unwrap();

        // Archived before its working directory was known, as when a batch does not say it:
        // indexing refuses it, so no reader ever sees it and there are no search terms to merge.
        conversation(&mut writer, "/a.jsonl", "a", "/w/secret/app", "secret plans");
        let key = FileKey { agent: "claude-code", path: "/a.jsonl" };
        let file = writer.reader().file(key).unwrap().unwrap();
        assert!(file.excluded);
        assert!(writer.reader().records(file.id, file.version, 0).unwrap().is_empty());
        assert_eq!(reader.sessions(Some(""), None, false, 10).unwrap().total, 0);
        assert_eq!(
            writer.reader().exclusion("claude-code", Some("a"), None).unwrap().as_deref(),
            Some("/w/secret")
        );
        assert_eq!((pending(&writer, "idx.search_cleanup"), pending(&writer, "pending_log_cleanup")), (0, 1));
        assert!(writer.finish_purge().unwrap());

        // A conversation whose working directory shows up only in a later batch: what was shown
        // of it goes when that batch is refused.
        let late = FileKey { agent: "claude-code", path: "/c.jsonl" };
        writer.append(late, FileRole::Main, &cursor(1), &["{}".into()], 1).unwrap();
        let record = ParsedRecord {
            session_id: Some("c".into()),
            events: vec![Event::Prompt { text: "early plans".into() }],
            ..Default::default()
        };
        for work in writer.reader().pending_index_work().unwrap() {
            writer.apply_index(&work, &[(0, record.clone())], 1).unwrap();
        }
        assert_eq!(reader.search("early", 10).unwrap().len(), 1);
        let found = writer.reader().exclusion("claude-code", Some("c"), Some("/w/secret/app")).unwrap();
        assert_eq!(found.as_deref(), Some("/w/secret"));
        let excluded = writer.exclude_file(late, FileRole::Main, &cursor(2), Some("c"), "/w/secret").unwrap();
        assert!(excluded.excluded);
        assert!(reader.search("early", 10).unwrap().is_empty());
        assert_eq!(reader.sessions(Some(""), None, false, 10).unwrap().total, 0);
        assert_eq!(pending(&writer, "idx.search_cleanup"), 1, "its prompt's terms are merged away");
        assert_eq!(writer.reader().file(late).unwrap().unwrap().cursor.offset, 2);
    }

    #[test]
    fn a_rewritten_conversation_found_excluded_has_its_old_prompts_merged_away() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        // Indexed while nothing named its working directory.
        let key = FileKey { agent: "claude-code", path: "/a.jsonl" };
        writer.append(key, FileRole::Main, &cursor(1), &["{}".into()], 1).unwrap();
        let early = ParsedRecord {
            session_id: Some("a".into()),
            events: vec![Event::Prompt { text: "early plans".into() }],
            ..Default::default()
        };
        for work in writer.reader().pending_index_work().unwrap() {
            writer.apply_index(&work, &[(0, early.clone())], 1).unwrap();
        }
        // The agent rewrote the file, naming the directory, and the directory was excluded
        // before the new version was indexed.
        writer.replace(key, FileRole::Main, &cursor(2), &["{}".into()], 1).unwrap();
        writer.exclude_dir("/w/secret", 0).unwrap();
        let rewritten = ParsedRecord { cwd: Some("/w/secret/app".into()), ..early };
        let work = writer.reader().pending_index_work().unwrap();
        assert!(work[0].reset);
        writer.apply_index(&work[0], &[(0, rewritten)], 1).unwrap();

        assert!(writer.reader().file(key).unwrap().unwrap().excluded);
        assert!(writer.reader().search("early", 10).unwrap().is_empty());
        assert_eq!(pending(&writer, "idx.search_cleanup"), 1);
    }

    #[test]
    fn logs_a_reader_holds_are_emptied_by_a_later_try() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        writer.conn().busy_timeout(std::time::Duration::ZERO).unwrap();
        conversation(&mut writer, "/a.jsonl", "a", "/w/secret/app", "secret plans");
        let reader = crate::Reader::open(dir.path()).unwrap();
        reader.conn.execute_batch("BEGIN; SELECT count(*) FROM idx.session;").unwrap();
        assert_eq!(writer.purge_under("/w/secret").unwrap(), 1);
        assert!(!writer.finish_purge().unwrap(), "the reader's snapshot holds the log");
        reader.conn.execute_batch("COMMIT").unwrap();
        assert!(writer.finish_purge().unwrap());
        assert_eq!((pending(&writer, "idx.search_cleanup"), pending(&writer, "pending_log_cleanup")), (0, 0));

        // A merge lost with its record, as power loss can do, is done again, and so is emptying
        // the logs when only the index half of a purge was kept: excluding the directory again
        // finds nothing to delete but finishes that cleanup.
        writer.conn().execute("INSERT INTO idx.search_cleanup (id) VALUES (1)", []).unwrap();
        assert_eq!(writer.purge_under("/w/secret").unwrap(), 0);
        assert!(writer.finish_purge().unwrap());
        assert_eq!(pending(&writer, "idx.search_cleanup"), 0);
    }

    #[test]
    fn another_spelling_of_the_directory_is_excluded_too() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        conversation(&mut writer, "/a.jsonl", "a", "/w//secret/app", "secret plans");
        conversation(&mut writer, "/b.jsonl", "b", "/w/secret-other", "other plans");
        assert_eq!(writer.purge_under("/w/secret/").unwrap(), 1);
        assert!(writer.reader().search("secret", 10).unwrap().is_empty());
        assert_eq!(writer.reader().search("other", 10).unwrap().len(), 1);
    }

    #[test]
    fn excluding_a_root_takes_everything_below_it() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        conversation(&mut writer, "/a.jsonl", "a", "/w/app", "plans");
        conversation(&mut writer, "/b.jsonl", "b", "C:\\work\\app", "plans");
        // `C:\` is not below `/`; how a drive root is matched is up to the platform's rules.
        assert_eq!(writer.purge_under("/").unwrap(), 1);
    }
}
