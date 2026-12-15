use super::*;
use crate::{Reader, Writer};

#[test]
fn a_damaged_index_header_is_reset_and_recreated() {
    let dir = tempfile::tempdir().unwrap();
    drop(Writer::open(dir.path()).unwrap());
    let archive = std::fs::read(dir.path().join(ARCHIVE)).unwrap();
    let settings = std::fs::read(dir.path().join(SETTINGS)).unwrap();
    std::fs::write(dir.path().join(INDEX), b"not a SQLite database").unwrap();
    drop(Writer::open(dir.path()).unwrap());
    drop(Reader::open(dir.path()).unwrap());
    assert_eq!(std::fs::read(dir.path().join(ARCHIVE)).unwrap(), archive);
    assert_eq!(std::fs::read(dir.path().join(SETTINGS)).unwrap(), settings);
}

#[test]
fn reset_waits_for_an_existing_wal_reader_without_removing_its_files() {
    let dir = tempfile::tempdir().unwrap();
    drop(Writer::open(dir.path()).unwrap());
    let path = dir.path().join(INDEX);
    let reader = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    reader.execute_batch("BEGIN; SELECT count(*) FROM schema_migration").unwrap();
    let before = std::fs::read(&path).unwrap();
    let error = reset_index(&path, Duration::ZERO).unwrap_err();
    assert!(matches!(error, StoreError::Sqlite(rusqlite::Error::SqliteFailure(error, _))
        if matches!(error.code, ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked)));
    assert_eq!(std::fs::read(&path).unwrap(), before);
    let count: u32 = reader.query_row("SELECT count(*) FROM schema_migration", [], |row| row.get(0)).unwrap();
    assert!(count > 0);
    drop(reader);
    reset_index(&path, Duration::ZERO).unwrap();
    drop(Writer::open(dir.path()).unwrap());
}

/// Break a data b-tree while leaving the SQLite header and migration table readable.
pub(crate) fn damage_page(path: &Path, table: &str) {
    let conn = Connection::open(path).unwrap();
    let root: u32 = conn
        .query_row("SELECT rootpage FROM sqlite_schema WHERE name = ?1", [table], |row| row.get(0))
        .unwrap();
    let page_size: u32 = conn.query_row("PRAGMA page_size", [], |row| row.get(0)).unwrap();
    drop(conn);
    let mut bytes = std::fs::read(path).unwrap();
    bytes[((root - 1) * page_size) as usize] = 0xff;
    std::fs::write(path, bytes).unwrap();
}

#[test]
fn routine_open_defers_data_page_scans_until_a_query_discovers_damage() {
    let dir = tempfile::tempdir().unwrap();
    drop(Writer::open(dir.path()).unwrap());
    let path = dir.path().join(INDEX);
    damage_page(&path, "session");
    assert!(inspect(&path, schema::Db::Index, true).is_err());
    inspect(&path, schema::Db::Index, false).unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let error = writer.reader().sessions_to_group(crate::GroupScope::All).unwrap_err();
    assert!(writer.recover_index(&error).unwrap());
    writer.reader().sessions_to_group(crate::GroupScope::All).unwrap();
    inspect(&path, schema::Db::Index, true).unwrap();
}

#[test]
fn damaged_authoritative_files_fence_all_writes_including_index_repair() {
    for (file, table) in [(ARCHIVE, "source_file"), (SETTINGS, "excluded_dir")] {
        for header in [true, false] {
            let dir = tempfile::tempdir().unwrap();
            drop(Writer::open(dir.path()).unwrap());
            let path = dir.path().join(file);
            if header {
                std::fs::write(&path, b"damaged authoritative file").unwrap();
            } else {
                damage_page(&path, table);
            }
            std::fs::write(dir.path().join(INDEX), b"damaged rebuildable index").unwrap();
            let before: Vec<_> =
                [ARCHIVE, INDEX, SETTINGS].map(|file| std::fs::read(dir.path().join(file)).unwrap()).into();
            let error = Writer::open(dir.path()).unwrap_err();
            assert!(matches!(&error, StoreError::Damaged { path: failed } if *failed == path));
            assert!(error.to_string().contains("restore it from a backup"));
            for (file, expected) in [ARCHIVE, INDEX, SETTINGS].into_iter().zip(before) {
                assert_eq!(std::fs::read(dir.path().join(file)).unwrap(), expected);
            }
        }
    }
}

#[test]
fn missing_authoritative_files_are_not_replaced_with_empty_databases() {
    for file in [ARCHIVE, SETTINGS] {
        let dir = tempfile::tempdir().unwrap();
        drop(Writer::open(dir.path()).unwrap());
        let path = dir.path().join(file);
        std::fs::remove_file(&path).unwrap();
        let index = std::fs::read(dir.path().join(INDEX)).unwrap();
        assert!(
            matches!(Writer::open(dir.path()), Err(StoreError::Damaged { path: failed }) if failed == path)
        );
        assert!(!path.exists());
        assert_eq!(std::fs::read(dir.path().join(INDEX)).unwrap(), index);
    }
}

#[test]
fn an_unknown_schema_is_never_treated_as_rebuildable_corruption() {
    for file in [ARCHIVE, INDEX, SETTINGS] {
        let dir = tempfile::tempdir().unwrap();
        drop(Writer::open(dir.path()).unwrap());
        let path = dir.path().join(file);
        let conn = Connection::open(&path).unwrap();
        conn.execute("INSERT INTO schema_migration (id, applied_at) VALUES ('29991231000000_future', 0)", [])
            .unwrap();
        drop(conn);
        damage_page(&dir.path().join(INDEX), "session");
        let before = std::fs::read(dir.path().join(INDEX)).unwrap();
        assert!(
            matches!(Writer::open(dir.path()), Err(StoreError::NewerSchema { path: failed, .. }) if failed == path)
        );
        assert_eq!(std::fs::read(dir.path().join(INDEX)).unwrap(), before);
    }
}

#[cfg(debug_assertions)]
#[test]
fn changed_migration_sql_never_triggers_a_reset() {
    let dir = tempfile::tempdir().unwrap();
    drop(Writer::open(dir.path()).unwrap());
    let path = dir.path().join(INDEX);
    let conn = Connection::open(&path).unwrap();
    conn.execute("UPDATE schema_migration SET sql_checksum = 'changed'", []).unwrap();
    drop(conn);
    damage_page(&path, "session");
    let before = std::fs::read(&path).unwrap();
    assert!(matches!(Writer::open(dir.path()), Err(StoreError::MigrationChanged { .. })));
    assert_eq!(std::fs::read(&path).unwrap(), before);
}

#[test]
fn a_reset_committed_before_migrations_is_safe_to_resume() {
    let dir = tempfile::tempdir().unwrap();
    drop(Writer::open(dir.path()).unwrap());
    std::fs::write(dir.path().join(INDEX), b"damaged index").unwrap();
    // The process can stop after VACUUM commits, before the empty schema is migrated.
    reset_index(&dir.path().join(INDEX), Duration::ZERO).unwrap();
    drop(Writer::open(dir.path()).unwrap());
    drop(Reader::open(dir.path()).unwrap());
}

#[test]
fn an_archive_from_before_settings_existed_can_still_upgrade() {
    let dir = tempfile::tempdir().unwrap();
    let archive = Connection::open(dir.path().join(ARCHIVE)).unwrap();
    archive.execute_batch(include_str!("../../migrations/archive/20261120000000_init.sql")).unwrap();
    archive
        .execute_batch(
            "CREATE TABLE schema_migration (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL);
        INSERT INTO schema_migration VALUES ('20261120000000_init', 0);",
        )
        .unwrap();
    drop(archive);
    drop(Writer::open(dir.path()).unwrap());
    assert!(dir.path().join(SETTINGS).exists());
    drop(Reader::open(dir.path()).unwrap());
}

#[test]
fn an_empty_file_left_by_the_first_open_can_initialize_but_a_truncated_profile_cannot() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(ARCHIVE), []).unwrap();
    drop(Writer::open(dir.path()).unwrap());
    std::fs::write(dir.path().join(ARCHIVE), []).unwrap();
    assert!(
        matches!(Writer::open(dir.path()), Err(StoreError::Damaged { path }) if path == dir.path().join(ARCHIVE))
    );
}

#[test]
fn an_index_open_error_is_not_permission_to_reset_it() {
    let dir = tempfile::tempdir().unwrap();
    drop(Writer::open(dir.path()).unwrap());
    let path = dir.path().join(INDEX);
    std::fs::remove_file(&path).unwrap();
    std::fs::create_dir(&path).unwrap();
    assert!(Writer::open(dir.path()).is_err());
    assert!(path.is_dir());
}

#[test]
fn an_orphaned_authoritative_wal_is_not_mistaken_for_a_fresh_profile() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(ARCHIVE), []).unwrap();
    let wal = dir.path().join("settings.db-wal");
    std::fs::write(&wal, b"retained recovery evidence").unwrap();
    assert!(matches!(Writer::open(dir.path()), Err(StoreError::Damaged { .. })));
    assert_eq!(std::fs::read(&wal).unwrap(), b"retained recovery evidence");
    assert!(std::fs::read(dir.path().join(ARCHIVE)).unwrap().is_empty());
}

#[test]
fn an_active_reader_delays_runtime_repair_and_the_writer_can_retry() {
    let dir = tempfile::tempdir().unwrap();
    drop(Writer::open(dir.path()).unwrap());
    let index = dir.path().join(INDEX);
    damage_page(&index, "session");
    let mut writer = Writer::open(dir.path()).unwrap();
    let error = writer.reader().sessions_to_group(crate::GroupScope::All).unwrap_err();
    let reader = Connection::open_with_flags(&index, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    reader.execute_batch("BEGIN; SELECT count(*) FROM schema_migration").unwrap();
    let before = std::fs::read(&index).unwrap();
    let blocked = writer.recover_index(&error).unwrap_err();
    assert_eq!(RecoveryRequest::from_error(&blocked), Some(RecoveryRequest::CheckDatabases));
    let StoreError::RecoveryBlocked(cause) = blocked else { panic!("retryable recovery failure") };
    assert!(matches!(*cause, StoreError::Sqlite(rusqlite::Error::SqliteFailure(error, _))
        if matches!(error.code, ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked)));
    assert_eq!(std::fs::read(&index).unwrap(), before);
    // The failed repair reattached idx: this is still physical damage, not a missing schema.
    assert!(corruption(&writer.reader().sessions_to_group(crate::GroupScope::All).unwrap_err()));
    drop(reader);
    assert!(writer.recover_index(&error).unwrap());
    writer.reader().sessions_to_group(crate::GroupScope::All).unwrap();
}

#[test]
fn authoritative_damage_discovered_by_a_query_stops_runtime_recovery() {
    let dir = tempfile::tempdir().unwrap();
    drop(Writer::open(dir.path()).unwrap());
    let settings = dir.path().join(SETTINGS);
    damage_page(&settings, "source_directory");
    let mut writer = Writer::open(dir.path()).unwrap();
    let before = std::fs::read(dir.path().join(INDEX)).unwrap();
    let error = writer.reader().source_directories().unwrap_err();
    assert!(matches!(writer.recover_index(&error), Err(StoreError::Damaged { path }) if path == settings));
    assert_eq!(std::fs::read(dir.path().join(INDEX)).unwrap(), before);
}

#[test]
fn failed_reattachment_requires_a_new_writer() {
    for missing_schema in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        writer.reader.conn.execute_batch("DETACH DATABASE idx").unwrap();
        let index = dir.path().join(INDEX);
        if missing_schema {
            // The reset committed, but migration could not finish (for example, disk full).
            reset_index(&index, Duration::ZERO).unwrap();
        } else {
            std::fs::remove_file(&index).unwrap();
            std::fs::create_dir(&index).unwrap();
        }
        assert!(matches!(writer.reattach_index(dir.path()), Err(StoreError::RestartRequired)));
    }
}

#[test]
fn a_search_failure_requests_recovery_of_a_real_fts_data_page() {
    use crate::query::tests::{index, record};
    use catch_domain::{Event, FileRole};
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    index(
        &mut writer,
        "/session",
        FileRole::Main,
        &[record(1, Event::Prompt { text: "search needle".into() })],
    );
    drop(writer);
    damage_page(&dir.path().join(INDEX), "prompt_fts_data");
    let mut writer = Writer::open(dir.path()).unwrap();
    assert!(writer.reader().pending_index_work().unwrap().is_empty());
    assert_eq!(writer.reader().sessions_to_group(crate::GroupScope::All).unwrap().len(), 1);
    let error = Reader::open(dir.path()).unwrap().search("needle", 10).unwrap_err();
    let request = RecoveryRequest::from_error(&error).unwrap();
    assert_eq!(request, RecoveryRequest::CheckDatabases);
    assert!(writer.recover_from_reader(&request).unwrap());
    inspect(&dir.path().join(INDEX), schema::Db::Index, true).unwrap();
    assert!(!writer.reader().pending_index_work().unwrap().is_empty());
}
