use catch_domain::{
    Cursor, Event, FileRole, Fingerprint, ParsedRecord, ProjectAssignment, ProjectEdit, WriteAction,
};
use catch_store::{FileKey, Writer};

use super::*;

fn index(writer: &mut Writer, session: &str, events: &[(Option<i64>, Event)]) {
    let path = format!("/{session}.jsonl");
    let key = FileKey { agent: "claude-code", path: &path };
    let cursor = Cursor {
        offset: 1,
        size: 1,
        modified: 0,
        compressed: false,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
    };
    writer.append(key, FileRole::Main, &cursor, &vec!["{}".into(); events.len()], 1).unwrap();
    for work in writer.reader().pending_index_work().unwrap() {
        let records: Vec<_> = events
            .iter()
            .enumerate()
            .map(|(seq, (at, event))| {
                (
                    seq as u64,
                    ParsedRecord {
                        session_id: Some(session.into()),
                        at: *at,
                        events: vec![event.clone()],
                        ..Default::default()
                    },
                )
            })
            .collect();
        writer.apply_index(&work, &records, records.len() as u64).unwrap();
    }
}

fn prompt(at: i64, text: &str) -> (Option<i64>, Event) {
    (Some(at), Event::Prompt { text: text.into() })
}
fn write(at: Option<i64>, action: WriteAction) -> (Option<i64>, Event) {
    (at, Event::FileWritten { path: "/work/docs/plan.md".into(), action })
}

#[test]
fn each_write_keeps_its_own_location_and_the_prompt_it_answered() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    index(
        &mut writer,
        "s1",
        &[
            prompt(10, "Write the plan"),
            write(Some(11), WriteAction::Created),
            prompt(12, "Keep other agents possible"),
            write(Some(13), WriteAction::Modified),
            write(Some(14), WriteAction::Modified),
            write(None, WriteAction::Modified),
        ],
    );
    let found = artifact_history(writer.reader(), "/work/docs/plan.md").unwrap();
    assert_eq!(found.writes.iter().map(|w| w.at).collect::<Vec<_>>(), [Some(14), Some(13), Some(11), None]);
    assert_eq!(
        found.writes.iter().map(|w| w.prompt.as_deref()).collect::<Vec<_>>(),
        [
            Some("Keep other agents possible"),
            Some("Keep other agents possible"),
            Some("Write the plan"),
            None
        ]
    );
    let file = writer.reader().file(FileKey { agent: "claude-code", path: "/s1.jsonl" }).unwrap().unwrap();
    assert_eq!(found.writes[0].record_id, format!("{}/4", file.id));
    assert_eq!(found.writes[2].action, ArtifactWriteAction::Created);
    assert!(artifact_history(writer.reader(), "/missing.md").unwrap().writes.is_empty());
}

#[test]
fn archived_and_hidden_conversations_are_counted_without_exposing_their_words() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    for session in ["shown", "archived", "hidden"] {
        index(&mut writer, session, &[prompt(10, session), write(Some(11), WriteAction::Modified)]);
    }
    writer.set_archived(FileKey { agent: "claude-code", path: "/archived.jsonl" }, true).unwrap();
    writer
        .set_projects(&[(
            "claude-code".into(),
            "hidden".into(),
            ProjectAssignment::Project { root: "/hidden".into() },
        )])
        .unwrap();
    writer.edit_project("/hidden", &ProjectEdit { hidden: true, ..Default::default() }).unwrap();
    let found = artifact_history(writer.reader(), "/work/docs/plan.md").unwrap();
    assert_eq!(found.writes.len(), 1);
    assert_eq!(found.writes[0].session_id, "shown");
    assert_eq!(found.left_out, 2);
    let recent = recent_writes(writer.reader(), "/work/docs/plan.md").unwrap();
    assert_eq!(recent.writes.len(), 1);
    assert_eq!(recent.writes[0].1.source, "/shown.jsonl");
}

#[test]
fn older_writes_are_bounded_and_counted() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    index(&mut writer, "s1", &(1..=60).map(|at| write(Some(at), WriteAction::Modified)).collect::<Vec<_>>());
    let found = artifact_history(writer.reader(), "/work/docs/plan.md").unwrap();
    assert_eq!(found.writes.len(), 50);
    assert_eq!(found.more, 10);
    assert_eq!(found.writes.first().unwrap().at, Some(60));
    assert_eq!(found.writes.last().unwrap().at, Some(11));
}
