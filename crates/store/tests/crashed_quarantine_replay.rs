use catch_domain::QuarantineReason;
use catch_store::{FileKey, FileQuarantine, QuarantineStage, Writer};
use rusqlite::Connection;

#[test]
fn files_isolated_before_the_crashed_reason_stay_isolated_and_a_crash_can_be_stored() {
    let dir = tempfile::tempdir().unwrap();
    let key = FileKey { agent: "codex", path: "/sessions/rollout.jsonl" };
    {
        let mut writer = Writer::open(dir.path()).unwrap();
        writer.quarantine_file(key, QuarantineStage::Archive, "3:1", QuarantineReason::ParserPanic).unwrap();
    }
    {
        // The table as it was before `crashed`, holding the same row.
        let archive = Connection::open(dir.path().join("archive.db")).unwrap();
        archive
            .execute_batch(
                "DROP TABLE document_quarantine;
                 ALTER TABLE source_quarantine RENAME TO current_quarantine;
                 CREATE TABLE source_quarantine (
                     agent TEXT NOT NULL,
                     path TEXT NOT NULL,
                     stage TEXT NOT NULL CHECK (stage IN ('source', 'archive')),
                     generation TEXT NOT NULL,
                     reason TEXT NOT NULL CHECK (reason IN ('reader_panic', 'parser_panic', 'invalid_data', 'unexpected_eof')),
                     PRIMARY KEY (agent, path, stage)
                 ) WITHOUT ROWID;
                 INSERT INTO source_quarantine SELECT * FROM current_quarantine;
                 DROP TABLE current_quarantine;
                 DELETE FROM schema_migration WHERE id = '20261130120000_crashed_quarantine';",
            )
            .unwrap();
    }
    let mut writer = Writer::open(dir.path()).unwrap();
    assert_eq!(
        writer.reader().file_quarantine(key, QuarantineStage::Archive).unwrap(),
        Some(FileQuarantine { generation: "3:1".into(), reason: QuarantineReason::ParserPanic })
    );
    writer.quarantine_file(key, QuarantineStage::Source, "7", QuarantineReason::Crashed).unwrap();
    drop(writer);
    let reader = catch_store::Reader::open(dir.path()).unwrap();
    assert_eq!(
        reader.file_quarantine(key, QuarantineStage::Source).unwrap(),
        Some(FileQuarantine { generation: "7".into(), reason: QuarantineReason::Crashed })
    );
    drop(reader);
    dir.close().unwrap();
}
