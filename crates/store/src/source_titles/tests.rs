use super::*;
use crate::query::tests::{index, record};
use catch_domain::{Event, FileRole};

fn name(id: &str, text: &str) -> SourceSessionTitle {
    SourceSessionTitle { session_id: id.into(), text: text.into() }
}

fn conversation(writer: &mut Writer) {
    index(writer, "/main.jsonl", FileRole::Main, &[record(10, Event::Prompt { text: "first words".into() })]);
}

fn archived_count(writer: &Writer) -> u32 {
    writer.conn().query_row("SELECT count(*) FROM source_session_title", [], |row| row.get(0)).unwrap()
}

#[test]
fn archive_commit_survives_restart_and_projection_retries_without_changing_activity() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    conversation(&mut writer);
    let before = writer.reader().session("claude-code", "s1").unwrap().unwrap();
    writer.archive_session_titles("claude-code", &[name("s1", "release preview")]).unwrap();
    assert!(writer.reader().session("claude-code", "s1").unwrap().unwrap().source_title.is_none());
    drop(writer);
    let mut writer = Writer::open(dir.path()).unwrap();
    writer.project_session_titles().unwrap();
    let after = writer.reader().session("claude-code", "s1").unwrap().unwrap();
    assert_eq!(after.source_title.as_deref(), Some("release preview"));
    assert_eq!(
        (after.started_at, after.updated_at, after.turn_count),
        (before.started_at, before.updated_at, before.turn_count)
    );
    let written = writer.total_changes();
    writer.archive_session_titles("claude-code", &[name("s1", "release preview")]).unwrap();
    writer.project_session_titles().unwrap();
    assert_eq!(writer.total_changes(), written, "an unchanged sync writes nothing");
    writer.archive_session_titles("claude-code", &[name("s1", "renamed")]).unwrap();
    writer.project_session_titles().unwrap();
    assert_eq!(
        writer.reader().session("claude-code", "s1").unwrap().unwrap().source_title.as_deref(),
        Some("renamed")
    );
}

#[test]
fn names_are_admitted_only_for_existing_main_conversations_of_the_same_agent() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    index(
        &mut writer,
        "/child.jsonl",
        FileRole::Sidechain,
        &[record(10, Event::Reply { text: "child reply".into() })],
    );
    writer.archive_session_titles("claude-code", &[name("s1", "child"), name("unknown", "orphan")]).unwrap();
    assert_eq!(archived_count(&writer), 0);
    conversation(&mut writer);
    writer.archive_session_titles("codex", &[name("s1", "wrong agent")]).unwrap();
    writer.archive_session_titles("claude-code", &[name("s1", " \n ")]).unwrap();
    assert_eq!(archived_count(&writer), 0);
    writer.archive_session_titles("claude-code", &[name("s1", "known")]).unwrap();
    assert_eq!(archived_count(&writer), 1);
    assert!(writer.reader().session("claude-code", "unknown").unwrap().is_none());
}

#[test]
fn excluded_names_are_purged_and_cannot_return_from_the_source_index() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    conversation(&mut writer);
    writer.archive_session_titles("claude-code", &[name("s1", "private title")]).unwrap();
    writer.project_session_titles().unwrap();
    assert_eq!(archived_count(&writer), 1);
    writer.exclude_dir("/work/app", 0).unwrap();
    // Admission checks settings even before the existing conversation has been purged.
    writer.archive_session_titles("claude-code", &[name("s1", "another private title")]).unwrap();
    assert_eq!(writer.purge_under("/work/app").unwrap(), 1);
    assert_eq!(archived_count(&writer), 0);
    writer.archive_session_titles("claude-code", &[name("s1", "private title")]).unwrap();
    writer.project_session_titles().unwrap();
    assert_eq!(archived_count(&writer), 0);
    assert!(writer.reader().session("claude-code", "s1").unwrap().is_none());
    assert!(writer.finish_purge().unwrap());
}

#[test]
fn replay_reads_the_archived_external_name_without_original_metadata() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    conversation(&mut writer);
    writer.archive_session_titles("claude-code", &[name("s1", "external name")]).unwrap();
    writer.project_session_titles().unwrap();
    writer.reparse_on_parser_change("claude-code", 2).unwrap();
    for work in writer.reader().pending_index_work().unwrap() {
        let mut parsed = record(10, Event::Prompt { text: "first words".into() });
        parsed.events.push(Event::SessionTitle { text: "embedded name".into(), manual: true });
        writer.apply_index(&work, &[(0, parsed)], 1).unwrap();
    }
    let session = writer.reader().session("claude-code", "s1").unwrap().unwrap();
    assert_eq!(session.source_title.as_deref(), Some("external name"));
    assert_eq!(session.updated_at, Some(10));
}
