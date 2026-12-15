//! Migrations: SQL files named by timestamp, applied in name order and recorded per database.
//! A program refuses a database that has a migration it does not know (ADR-0001 §8).

use std::path::Path;

use rusqlite::Connection;
#[cfg(debug_assertions)]
use rusqlite::OptionalExtension as _;
use xxhash_rust::xxh3::xxh3_128;

use crate::{Result, StoreError};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Db {
    Archive,
    Index,
    Settings,
}

pub(crate) struct Migration {
    pub db: Db,
    pub id: &'static str,
    pub sql: &'static str,
}

include!(concat!(env!("OUT_DIR"), "/migrations.rs"));

fn known(db: Db) -> impl Iterator<Item = &'static Migration> {
    MIGRATIONS.iter().filter(move |m| m.db == db)
}

fn applied(conn: &Connection, schema: &str) -> Result<Vec<String>> {
    let exists: bool = conn.query_row(
        &format!("SELECT count(*) > 0 FROM {schema}.sqlite_master WHERE name = 'schema_migration'"),
        [],
        |row| row.get(0),
    )?;
    if !exists {
        return Ok(Vec::new());
    }
    let mut stmt = conn.prepare(&format!("SELECT id FROM {schema}.schema_migration ORDER BY id"))?;
    let ids = stmt.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(ids)
}

fn refuse_newer(applied: &[String], db: Db, path: &Path) -> Result<()> {
    match applied.iter().find(|id| !known(db).any(|m| m.id == id.as_str())) {
        Some(id) => Err(StoreError::NewerSchema { path: path.to_path_buf(), migration: id.clone() }),
        None => Ok(()),
    }
}

fn has_sql_checksum(conn: &Connection) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('schema_migration') WHERE name = 'sql_checksum')",
        [],
        |row| row.get(0),
    )?)
}

fn sql_checksum(sql: &str) -> String {
    format!("{:032x}", xxh3_128(sql.as_bytes()))
}

/// Check every database before the writer applies any migrations or starts sync.
#[cfg(debug_assertions)]
pub(crate) fn check_applied_sql(path: &Path, db: Db) -> Result<()> {
    if !path.try_exists()? {
        return Ok(());
    }
    let conn = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    if !has_sql_checksum(&conn)? {
        return Ok(());
    }
    let mut stmt = conn.prepare("SELECT sql_checksum FROM schema_migration WHERE id = ?1")?;
    for migration in known(db) {
        let expected =
            stmt.query_row([migration.id], |row| row.get::<_, Option<String>>(0)).optional()?.flatten();
        if expected.is_some_and(|checksum| checksum != sql_checksum(migration.sql)) {
            return Err(StoreError::MigrationChanged {
                path: path.to_path_buf(),
                migration: migration.id.to_owned(),
            });
        }
    }
    Ok(())
}

/// This archive migration shipped with settings.db; earlier archives legitimately lack it.
pub(crate) fn requires_settings(conn: &Connection) -> Result<bool> {
    Ok(applied(conn, "main")?.iter().any(|id| id == "20261120140000_excluded_files"))
}

/// Refuses unknown migrations without changing the database, before any recovery or migration.
pub(crate) fn check_compatible(conn: &Connection, path: &Path, db: Db) -> Result<()> {
    refuse_newer(&applied(conn, "main")?, db, path)
}

/// Brings one database file up to this program's schema. Only a writer calls this.
pub(crate) fn migrate(path: &Path, db: Db) -> Result<()> {
    let mut conn = Connection::open(path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    let done = applied(&conn, "main")?;
    refuse_newer(&done, db, path)?;
    let tx = conn.transaction()?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migration (
            id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL, sql_checksum TEXT
        )",
    )?;
    if !has_sql_checksum(&tx)? {
        tx.execute_batch("ALTER TABLE schema_migration ADD COLUMN sql_checksum TEXT")?;
    }
    for migration in known(db) {
        let checksum = sql_checksum(migration.sql);
        if done.iter().any(|id| id == migration.id) {
            // Older stores only recorded the ID; the current SQL is their first baseline.
            tx.execute(
                "UPDATE schema_migration SET sql_checksum = ?2 WHERE id = ?1 AND sql_checksum IS NULL",
                (migration.id, checksum),
            )?;
        } else {
            tx.execute_batch(migration.sql)?;
            tx.execute(
                "INSERT INTO schema_migration (id, applied_at, sql_checksum) VALUES (?1, unixepoch() * 1000, ?2)",
                (migration.id, checksum),
            )?;
        }
    }
    tx.commit()?;
    Ok(())
}

/// A reader cannot migrate, so it needs exactly the schema it knows.
pub(crate) fn check_current(conn: &Connection, dir: &Path) -> Result<()> {
    for (db, schema) in [(Db::Archive, "main"), (Db::Index, "idx"), (Db::Settings, "settings")] {
        let done = applied(conn, schema)?;
        refuse_newer(&done, db, dir)?;
        if known(db).any(|m| !done.iter().any(|id| id == m.id)) {
            return Err(StoreError::OlderSchema(dir.to_path_buf()));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::tests::{index, record};
    use crate::{PromptChoice, Reader, Writer};
    use catch_domain::{Event, FileRole, ProjectAssignment, ProjectEdit};

    const PROMPT_ALIAS_REPAIR: &str = "20261123120000_repair_prompt_choice_alias";

    #[test]
    fn recognized_metadata_upgrade_replays_only_files_with_stale_unknown_records() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let metadata = [
            "api-request",
            "api-request-blob",
            "api-request-shape",
            "cost-state",
            "mode",
            "session-owner",
            "agent-name",
            "custom-title",
            "inter_agent_communication_metadata",
        ];
        for (n, kind) in metadata.iter().enumerate() {
            index(
                &mut writer,
                &format!("/metadata-{n}.jsonl"),
                FileRole::Main,
                &[record(10, Event::Unknown { record_type: (*kind).into(), metadata: false })],
            );
        }
        index(
            &mut writer,
            "/future.jsonl",
            FileRole::Main,
            &[record(10, Event::Unknown { record_type: "future-metadata".into(), metadata: false })],
        );
        index(
            &mut writer,
            "/healthy.jsonl",
            FileRole::Main,
            &[record(10, Event::Prompt { text: "keep this prompt".into() })],
        );
        writer
            .conn()
            .execute(
                "DELETE FROM idx.schema_migration WHERE id = ?1",
                ["20261124000000_recognized_session_metadata"],
            )
            .unwrap();
        drop(writer);

        let mut writer = Writer::open(dir.path()).unwrap();
        let pending = writer.reader().pending_index_work().unwrap();
        assert_eq!(pending.len(), metadata.len());
        for work in pending {
            assert!(work.path.starts_with("/metadata-"));
            assert!(work.reset);
            assert_eq!(work.from_seq, 0);
            assert_eq!(writer.reader().records(work.file_id, work.version, 0).unwrap().len(), 1);
            writer.apply_index(&work, &[(0, Default::default())], 1).unwrap();
        }
        assert!(writer.reader().pending_index_work().unwrap().is_empty());
        assert_eq!(
            writer.reader().source_counts().unwrap()[0].unknown_records,
            [catch_domain::Counted { name: "future-metadata".into(), count: 1 }]
        );
        assert_eq!(writer.reader().search("keep this prompt", 10).unwrap().len(), 1);
    }

    #[test]
    fn data_from_a_newer_catch_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        drop(Writer::open(dir.path()).unwrap());
        let conn = Connection::open(dir.path().join(crate::INDEX)).unwrap();
        conn.execute("INSERT INTO schema_migration (id, applied_at) VALUES ('29991231000000_future', 0)", [])
            .unwrap();
        drop(conn);
        assert!(matches!(Writer::open(dir.path()), Err(StoreError::NewerSchema { .. })));
        assert!(matches!(Reader::open(dir.path()), Err(StoreError::NewerSchema { .. })));
    }

    #[test]
    fn a_legacy_history_gets_a_baseline_without_rerunning_migrations() {
        let dir = tempfile::tempdir().unwrap();
        drop(Writer::open(dir.path()).unwrap());
        let path = dir.path().join(crate::INDEX);
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("ALTER TABLE schema_migration DROP COLUMN sql_checksum;").unwrap();
        let before = applied(&conn, "main").unwrap();
        drop(conn);

        drop(Writer::open(dir.path()).unwrap());
        let conn = Connection::open(&path).unwrap();
        assert_eq!(applied(&conn, "main").unwrap(), before);
        for migration in known(Db::Index) {
            let stored: String = conn
                .query_row("SELECT sql_checksum FROM schema_migration WHERE id = ?1", [migration.id], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(stored, sql_checksum(migration.sql));
        }
    }

    #[cfg(debug_assertions)]
    #[test]
    fn the_writer_reports_changed_sql_before_migrating_any_database() {
        let dir = tempfile::tempdir().unwrap();
        let index_path = dir.path().join(crate::INDEX);
        let migration = known(Db::Index).next().unwrap();
        // Simulate a dev build that ran different SQL under the same ID.
        let conn = Connection::open(&index_path).unwrap();
        let old_sql = "CREATE TABLE earlier_index (id INTEGER)";
        conn.execute_batch(
            "CREATE TABLE schema_migration (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL, sql_checksum TEXT);",
        )
        .unwrap();
        conn.execute_batch(old_sql).unwrap();
        conn.execute(
            "INSERT INTO schema_migration VALUES (?1, 0, ?2)",
            (migration.id, sql_checksum(old_sql)),
        )
        .unwrap();
        drop(conn);

        let error = Writer::open(dir.path()).unwrap_err();
        assert!(matches!(
            &error,
            StoreError::MigrationChanged { path, migration: id } if path == &index_path && id == migration.id
        ));
        assert!(error.to_string().contains(&format!("{}.sql", migration.id)));
        assert!(!dir.path().join(crate::ARCHIVE).exists());
        assert!(!dir.path().join(crate::SETTINGS).exists());
    }

    #[test]
    fn repairs_missing_prompt_choice_alias_and_replays_the_archive() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let first = record(10, Event::Prompt { text: "indexed prompt".into() });
        index(&mut writer, "/s1.jsonl", FileRole::Main, &[first]);
        let original_key = "wrapped".to_owned();
        writer.set_prompt_choice(std::slice::from_ref(&original_key), PromptChoice::Marked).unwrap();
        writer.conn().execute_batch("DROP TABLE idx.prompt_choice_alias").unwrap();
        writer
            .conn()
            .execute("DELETE FROM idx.schema_migration WHERE id = ?1", [PROMPT_ALIAS_REPAIR])
            .unwrap();
        drop(writer);

        let mut writer = Writer::open(dir.path()).unwrap();
        let work = writer.reader().pending_index_work().unwrap();
        let [pending] = &work[..] else { panic!("one file to reindex") };
        assert!(pending.reset);
        assert_eq!(pending.from_seq, 0);
        assert_eq!(writer.reader().records(pending.file_id, pending.version, 0).unwrap().len(), 1);
        let corrected_key = "corrected".to_owned();
        writer
            .apply_index_with_prompt_aliases(
                pending,
                &[(0, record(10, Event::Prompt { text: "corrected prompt".into() }))],
                1,
                &[(original_key, corrected_key.clone())],
            )
            .unwrap();
        drop(writer);

        let reader = Reader::open(dir.path()).unwrap();
        assert!(reader.pending_index_work().unwrap().is_empty());
        assert_eq!(reader.prompt_choices().unwrap()[&corrected_key].choice, PromptChoice::Marked);
        assert!(reader.search("indexed", 10).unwrap().is_empty());
        assert_eq!(reader.search("corrected", 10).unwrap().len(), 1);
    }

    #[test]
    fn leaves_healthy_prompt_alias_indexes_current() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let first = record(10, Event::Prompt { text: "indexed prompt".into() });
        index(&mut writer, "/s1.jsonl", FileRole::Main, &[first]);
        writer
            .conn()
            .execute("DELETE FROM idx.schema_migration WHERE id = ?1", [PROMPT_ALIAS_REPAIR])
            .unwrap();
        drop(writer);

        let writer = Writer::open(dir.path()).unwrap();
        assert!(writer.reader().pending_index_work().unwrap().is_empty());
        assert_eq!(writer.reader().search("indexed", 10).unwrap().len(), 1);
    }

    #[test]
    fn history_input_upgrade_replays_indexed_archive_without_touching_project_edits() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let prompt = |text: &str| Event::Prompt { text: text.into() };
        index(
            &mut writer,
            "/s1.jsonl",
            FileRole::Main,
            &[record(10, prompt("outdated wrapper")), record(20, prompt("outdated image wrapper"))],
        );
        let project = ProjectAssignment::Project { root: "/work/app".into() };
        writer.set_projects(&[("claude-code".into(), "s1".into(), project)]).unwrap();
        writer
            .edit_project("/work/app", &ProjectEdit { name: Some("my project".into()), ..Default::default() })
            .unwrap();
        let old_key = "wrapped".to_owned();
        let new_key = "corrected".to_owned();
        writer.set_prompt_choice(std::slice::from_ref(&old_key), PromptChoice::Marked).unwrap();
        let migration = known(Db::Index).find(|migration| migration.id.ends_with("_history_inputs")).unwrap();
        writer
            .conn()
            .execute_batch("DROP TABLE idx.image_prompt; DROP TABLE idx.prompt_choice_alias")
            .unwrap();
        writer
            .conn()
            .execute(
                "DELETE FROM idx.schema_migration WHERE id IN (?1, ?2)",
                (migration.id, PROMPT_ALIAS_REPAIR),
            )
            .unwrap();
        drop(writer);

        let mut writer = Writer::open(dir.path()).unwrap();
        let work = writer.reader().pending_index_work().unwrap();
        let [pending] = &work[..] else { panic!("one file to reindex") };
        assert!(pending.reset);
        assert_eq!(pending.from_seq, 0);
        assert_eq!(writer.reader().records(pending.file_id, pending.version, 0).unwrap().len(), 2);
        let records = [(0, record(10, prompt("corrected query"))), (1, record(20, Event::ImagePrompt))];
        let aliases = [(old_key.clone(), new_key.clone())];
        writer.apply_index_with_prompt_aliases(pending, &records, 2, &aliases).unwrap();
        assert!(writer.reader().pending_index_work().unwrap().is_empty());
        assert!(writer.reader().search("outdated", 10).unwrap().is_empty());
        assert_eq!(writer.reader().search("corrected", 10).unwrap().len(), 1);
        let session = writer.reader().session("claude-code", "s1").unwrap().unwrap();
        assert_eq!(session.first_prompt.as_deref(), Some("corrected query"));
        assert_eq!((session.has_user_image, session.turn_count), (Some(true), 2));
        assert_eq!(writer.reader().activity(0).unwrap()[0].spans[0].start, 10);
        assert_eq!(writer.reader().projects().unwrap()[0].name, "my project");

        let choices = |writer: &Writer| writer.reader().prompt_choices().unwrap();
        assert_eq!(choices(&writer)[&new_key].choice, PromptChoice::Marked);
        writer.set_prompt_choice(std::slice::from_ref(&old_key), PromptChoice::Removed).unwrap();
        assert_eq!(choices(&writer)[&new_key].choice, PromptChoice::Removed);
        writer.set_prompt_choice(std::slice::from_ref(&new_key), PromptChoice::Automatic).unwrap();
        let decided = choices(&writer);
        writer.apply_index_with_prompt_aliases(pending, &records, 2, &aliases).unwrap();
        assert_eq!(choices(&writer), decided);
        assert_eq!(decided[&new_key].choice, PromptChoice::Automatic);
        assert_eq!(decided[&old_key].choice, PromptChoice::Removed);
    }
}
