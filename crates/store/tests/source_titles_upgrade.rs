//! Older profiles gain external titles without replacing their archive or user settings.

use catch_domain::{Cursor, Event, FileRole, Fingerprint, ParsedRecord, SourceSessionTitle};
use catch_store::{FileKey, Writer};
use rusqlite::Connection;

#[test]
fn an_existing_profile_accepts_external_names_after_the_archive_migration() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let cursor = Cursor {
        offset: 1,
        size: 1,
        modified: 0,
        compressed: false,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
    };
    writer
        .append(FileKey { agent: "codex", path: "/main.jsonl" }, FileRole::Main, &cursor, &["{}".into()], 1)
        .unwrap();
    let work = writer.reader().pending_index_work().unwrap().remove(0);
    let prompt = ParsedRecord {
        session_id: Some("s1".into()),
        events: vec![Event::Prompt { text: "recorded first words".into() }],
        ..Default::default()
    };
    writer.apply_index(&work, &[(0, prompt)], 1).unwrap();
    drop(writer);
    let archive = Connection::open(dir.path().join("archive.db")).unwrap();
    archive.execute_batch("DROP TABLE source_session_title").unwrap();
    archive
        .execute("DELETE FROM schema_migration WHERE id = ?1", ["20261126120000_source_session_titles"])
        .unwrap();
    drop(archive);
    let mut writer = Writer::open(dir.path()).unwrap();
    writer
        .archive_session_titles(
            "codex",
            &[SourceSessionTitle { session_id: "s1".into(), text: "Recorded name".into() }],
        )
        .unwrap();
    writer.project_session_titles().unwrap();
    let session = writer.reader().session("codex", "s1").unwrap().unwrap();
    assert_eq!(session.source_title.as_deref(), Some("Recorded name"));
    assert_eq!(session.first_prompt.as_deref(), Some("recorded first words"));
    assert!(writer.reader().pending_index_work().unwrap().is_empty());
    drop(writer);
}
