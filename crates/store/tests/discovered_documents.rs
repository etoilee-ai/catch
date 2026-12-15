mod index_replay;

use catch_domain::{ArtifactSource, ParsedRecord};
use catch_store::{FileKey, Writer};
use rusqlite::Connection;

fn record() -> ParsedRecord {
    index_replay::prompt("make a document")
}

#[test]
fn observation_survives_index_rebuild_and_is_removed_by_exclusion() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let key = FileKey { agent: "codex", path: "/session.jsonl" };
    index_replay::index(&mut writer, key, record());
    let session = writer.reader().document_sessions().unwrap().remove(0);
    writer.record_documents(&[(session.clone(), "/work/app/report.pdf".into(), 10)]).unwrap();
    let changes = writer.total_changes();
    writer.record_documents(&[(session.clone(), "/work/app/report.pdf".into(), 10)]).unwrap();
    assert_eq!(writer.total_changes(), changes);
    assert_eq!(writer.reader().written_files(None).unwrap()[0].source, ArtifactSource::SessionWindow);
    drop(writer);
    std::fs::remove_file(dir.path().join("index.db")).unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let work = writer.reader().pending_index_work().unwrap().remove(0);
    writer.apply_index(&work, &[(0, record())], 1).unwrap();
    assert_eq!(writer.reader().written_files(None).unwrap().len(), 1);
    assert_eq!(writer.reader().searchable_files().unwrap().len(), 1);
    writer.exclude_dir("/work/app", 20).unwrap();
    writer.purge_under("/work/app").unwrap();
    writer.record_documents(&[(session.clone(), "/work/app/report.pdf".into(), 10)]).unwrap();
    assert!(writer.reader().written_files(None).unwrap().is_empty());
    drop(writer);
    let archive = Connection::open(dir.path().join("archive.db")).unwrap();
    assert_eq!(
        archive.query_row("SELECT count(*) FROM discovered_document", [], |r| r.get::<_, i64>(0)).unwrap(),
        0
    );
}

#[test]
fn upgrade_replays_record_windows_and_reset_discards_old_boundaries() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let key = FileKey { agent: "codex", path: "/session.jsonl" };
    index_replay::index(&mut writer, key, record());
    drop(writer);
    let index = index_replay::previous_index(dir.path(), "20261127160000_record_window");
    index.execute_batch("ALTER TABLE file_progress DROP COLUMN first_record_at; ALTER TABLE file_progress DROP COLUMN last_record_at;").unwrap();
    drop(index);
    let archive = Connection::open(dir.path().join("archive.db")).unwrap();
    archive.execute_batch("DROP TABLE discovered_document; DELETE FROM schema_migration WHERE id = '20261127160000_discovered_documents';").unwrap();
    drop(archive);
    let mut writer = Writer::open(dir.path()).unwrap();
    let work = writer.reader().pending_index_work().unwrap().remove(0);
    assert!(work.reset);
    let mut fresh = record();
    fresh.at = Some(100);
    writer.apply_index(&work, &[(0, fresh)], 1).unwrap();
    let window = writer.reader().document_sessions().unwrap().remove(0);
    assert_eq!((window.first, window.last), (100, 100));
    writer.record_documents(&[(window.clone(), "/work/app/report.pdf".into(), 100)]).unwrap();
    assert_eq!(writer.reader().written_files(None).unwrap().len(), 1);
}
