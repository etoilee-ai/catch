//! `archive.db` keeps reading positions and project observations as the JSON of domain types, and
//! the archive cannot be rebuilt: a renamed field or variant would make every existing row
//! unreadable. These rows are written in the format archives hold today; changing a domain type
//! in a way that breaks them needs a migration of the stored JSON, not a new expected string.

use catch_domain::{DirLevel, Fingerprint, GitEntry, Observation, ObservationStatus};
use rusqlite::params;

use super::*;

const KEY: FileKey<'static> = FileKey { agent: "claude-code", path: "/s.jsonl" };

const CURSOR: &str = r#"{"offset":12,"fingerprint":{"head_len":4,"head":5,"tail_len":6,"tail":7},"size":40,"modified":1700000000000,"compressed":true}"#;
/// Rows written before compressed sources were read have no `compressed`.
const CURSOR_BEFORE_COMPRESSION: &str = r#"{"offset":12,"fingerprint":{"head_len":4,"head":5,"tail_len":6,"tail":7},"size":40,"modified":1700000000000}"#;

const OBSERVATION: &str = r#"{"cwd":"/w/app","status":"resolved","levels":[{"dir":"/w/app","git":{"kind":"linked","common_dir":"/w/main/.git"},"markers":["package.json"]},{"dir":"/w","git":{"kind":"linked","common_dir":null},"markers":[]},{"dir":"/","git":{"kind":"repository"},"markers":[]},{"dir":"/x","git":null,"markers":[]}]}"#;

fn cursor(compressed: bool) -> Cursor {
    let fingerprint = Fingerprint { head_len: 4, head: 5, tail_len: 6, tail: 7 };
    Cursor { offset: 12, fingerprint, size: 40, modified: 1_700_000_000_000, compressed }
}

fn observation() -> Observation {
    let level = |dir: &str, git: Option<GitEntry>, markers: &[&str]| DirLevel {
        dir: dir.into(),
        git,
        markers: markers.iter().map(|m| (*m).to_owned()).collect(),
        remote: None,
        remote_unread: None,
    };
    Observation {
        issue: None,
        needs_recheck: false,
        cwd: "/w/app".into(),
        status: ObservationStatus::Resolved,
        levels: vec![
            level(
                "/w/app",
                Some(GitEntry::Linked { common_dir: Some("/w/main/.git".into()) }),
                &["package.json"],
            ),
            level("/w", Some(GitEntry::Linked { common_dir: None }), &[]),
            level("/", Some(GitEntry::Repository), &[]),
            level("/x", None, &[]),
        ],
    }
}

fn stored_cursor(writer: &Writer) -> String {
    writer.conn().query_row("SELECT cursor FROM source_file", [], |row| row.get(0)).unwrap()
}

#[test]
fn reading_positions_stored_today_read_back() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    writer.append(KEY, FileRole::Main, &cursor(true), &["{}".into()], 1).unwrap();
    assert_eq!(stored_cursor(&writer), CURSOR, "a new position is stored in today's format");

    for (stored, compressed) in [(CURSOR, true), (CURSOR_BEFORE_COMPRESSION, false)] {
        writer.conn().execute("UPDATE source_file SET cursor = ?1", [stored]).unwrap();
        let state = writer.reader().file(KEY).unwrap().expect("the file is archived");
        assert_eq!(state.cursor, cursor(compressed), "{stored}");
    }
}

#[test]
fn project_observations_stored_today_read_back() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    writer.put_observation(&observation(), 1).unwrap();
    let stored: String =
        writer.conn().query_row("SELECT data FROM observation", [], |row| row.get(0)).unwrap();
    assert_eq!(stored, OBSERVATION, "a new observation is stored in today's format");

    writer.conn().execute("DELETE FROM observation", []).unwrap();
    writer
        .conn()
        .execute(
            "INSERT INTO observation (cwd, status, observed_at, data) VALUES (?1, 'resolved', 1, ?2)",
            params!["/w/app", OBSERVATION],
        )
        .unwrap();
    assert_eq!(writer.reader().observation("/w/app").unwrap(), Some(observation()));
}

#[test]
fn every_observation_status_keeps_its_stored_name() {
    for (status, name) in [
        (ObservationStatus::Resolved, "\"resolved\""),
        (ObservationStatus::Missing, "\"missing\""),
        (ObservationStatus::PermissionDenied, "\"permission_denied\""),
    ] {
        assert_eq!(serde_json::to_string(&status).unwrap(), name);
        assert_eq!(serde_json::from_str::<ObservationStatus>(name).unwrap(), status);
    }
}
