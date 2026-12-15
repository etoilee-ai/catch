use catch_domain::{Cursor, FileRole, Fingerprint};
use catch_store::{FileKey, Writer};

#[test]
fn redacting_sealed_and_open_blocks_preserves_records_cursor_and_archive_identity() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let key = FileKey { agent: "test", path: "/gone.jsonl" };
    let cursor = Cursor {
        offset: 123,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
        size: 123,
        modified: 0,
        compressed: false,
    };
    let lines = ["secret".repeat(12000), "unchanged".into(), "last-secret".into()];
    let state = writer.append(key, FileRole::Main, &cursor, &lines, 1).unwrap();
    let replacements = [(0, "redacted".into()), (2, "last-redacted".into())];
    writer.redact_archived_records(state.id, state.version, &replacements).unwrap();
    assert_eq!(
        writer.reader().records(state.id, state.version, 0).unwrap(),
        [(0, "redacted".into()), (1, "unchanged".into()), (2, "last-redacted".into())]
    );
    let after = writer.reader().file(key).unwrap().unwrap();
    assert_eq!(
        (after.id, after.version, after.record_count, after.cursor),
        (state.id, state.version, 3, cursor)
    );
    let changes = writer.total_changes();
    writer.redact_archived_records(state.id, state.version, &replacements).unwrap();
    assert_eq!(writer.total_changes(), changes, "already reduced records write nothing");
    drop(writer);
    let conn = rusqlite::Connection::open(dir.path().join("archive.db")).unwrap();
    let raw_bytes: i64 = conn.query_row("SELECT sum(raw_bytes) FROM block", [], |row| row.get(0)).unwrap();
    assert_eq!(raw_bytes, "redacted\nunchanged\nlast-redacted\n".len() as i64);
    drop(conn);
    dir.close().unwrap();
}
