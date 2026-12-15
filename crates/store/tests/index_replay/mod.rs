use std::path::Path;

use catch_domain::{Cursor, Event, FileRole, Fingerprint, ParsedRecord};
use catch_store::{FileKey, Writer};
use rusqlite::{Connection, OpenFlags};

pub fn prompt(text: &str) -> ParsedRecord {
    ParsedRecord {
        session_id: Some("s1".into()),
        at: Some(10),
        cwd: Some("/work/app".into()),
        events: vec![Event::Prompt { text: text.into() }],
        ..Default::default()
    }
}

pub fn index(writer: &mut Writer, key: FileKey<'_>, record: ParsedRecord) {
    let cursor = Cursor {
        offset: 1,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
        size: 1,
        modified: 0,
        compressed: false,
    };
    writer.append(key, FileRole::Main, &cursor, &["{}".into()], 1).expect("append a fixture record");
    let work = writer.reader().pending_index_work().expect("read pending fixture records").remove(0);
    writer.apply_index(&work, &[(0, record)], 1).expect("index the fixture record");
}

/// Build the old index in a temp profile after the writer has closed its connections.
pub fn previous_index(dir: &Path, migration: &str) -> Connection {
    let index = Connection::open_with_flags(dir.join("index.db"), OpenFlags::SQLITE_OPEN_READ_WRITE)
        .expect("open the fixture index");
    assert_eq!(
        index
            .execute("DELETE FROM schema_migration WHERE id = ?1", [migration])
            .expect("forget the migration"),
        1,
    );
    index
}
