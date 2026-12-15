use std::path::Path;

use catch_domain::{Event, FileRole};

use super::*;
use crate::backup::tests::{DAY, archive_record, records, room};
use crate::recovery::tests::damage_page;
use crate::{FileKey, Reader, SETTINGS, Writer};

const BIG: usize = 70 * 1024;

/// A record large enough to seal its block on its own.
fn big(tag: &str) -> String {
    format!("{tag}{}", "x".repeat(BIG))
}

/// Makes the block at `first_seq` of `path` undecodable while SQLite still stores it intact.
fn damage_block(dir: &Path, path: &str, first_seq: i64) {
    let conn = Connection::open(dir.join(ARCHIVE)).unwrap();
    let changed = conn
        .execute(
            "UPDATE block SET data = CASE sealed WHEN 1 THEN X'00010203' ELSE X'FF' END
             WHERE first_seq = ?2 AND file_id = (SELECT id FROM source_file WHERE path = ?1)",
            rusqlite::params![path, first_seq],
        )
        .unwrap();
    assert_eq!(changed, 1);
}

fn offer(dir: &Path, reported: &str) -> Recovery {
    recovery_offer(dir, &dir.join(reported)).unwrap().expect("a recovery is offered")
}

fn dropped(path: &str) -> DroppedFile {
    DroppedFile { agent: "claude-code".into(), path: path.into(), session_id: None, first_prompt: None }
}

#[test]
fn an_unreadable_sealed_block_is_copied_back_and_what_came_after_it_is_kept() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    archive_record(&mut writer, "/a.jsonl", &big("sealed"));
    archive_record(&mut writer, "/a.jsonl", "tail");
    writer.back_up_if_due(DAY, room).unwrap();
    drop(writer);
    damage_block(dir.path(), "/a.jsonl", 0);
    let mut writer = Writer::open(dir.path()).unwrap();
    archive_record(&mut writer, "/a.jsonl", "after the damage");
    archive_record(&mut writer, "/b.jsonl", "a conversation after the damage");
    // Marked, since it copied the damaged block; the readable backup before it stays.
    writer.back_up_if_due(2 * DAY, room).unwrap();
    drop(writer);

    let offered = offer(dir.path(), ARCHIVE);
    assert_eq!(
        offered,
        Recovery { restore: None, dropped: Vec::new() },
        "a repair in place goes back nowhere"
    );
    let recovered = recover(dir.path(), &dir.path().join(ARCHIVE), &offered, 3 * DAY).unwrap();
    assert_eq!(recovered, Recovered { files: Vec::new(), kept: None, repaired: 1, dropped: 0 });
    assert!(!dir.path().join(INDEX).exists(), "restored bodies must pass current archive redaction");
    assert!(repair::unreadable_blocks(&dir.path().join(ARCHIVE)).unwrap().is_empty());
    drop(Writer::open(dir.path()).unwrap());
    assert_eq!(records(dir.path(), "/a.jsonl"), [big("sealed"), "tail".into(), "after the damage".into()]);
    assert_eq!(records(dir.path(), "/b.jsonl"), ["a conversation after the damage"]);
}

#[test]
fn a_backup_predating_redaction_cannot_skip_replay_with_an_up_to_date_index() {
    let dir = tempfile::tempdir().unwrap();
    let key = FileKey { agent: "claude-code", path: "/a.jsonl" };
    let mut writer = Writer::open(dir.path()).unwrap();
    archive_record(&mut writer, key.path, "old-sensitive-body");
    let work = writer.reader().pending_index_work().unwrap().remove(0);
    let parsed = catch_domain::ParsedRecord { session_id: Some("session".into()), ..Default::default() };
    writer.apply_index(&work, &[(0, parsed)], 1).unwrap();
    writer.back_up_if_due(DAY, room).unwrap();
    writer.redact_archived_records(work.file_id, work.version, &[(0, "redacted".into())]).unwrap();
    assert!(writer.reader().pending_index_work().unwrap().is_empty());
    drop(writer);
    damage_block(dir.path(), key.path, 0);

    let offered = offer(dir.path(), ARCHIVE);
    recover(dir.path(), &dir.path().join(ARCHIVE), &offered, 2 * DAY).unwrap();
    let writer = Writer::open(dir.path()).unwrap();
    let pending = writer.reader().pending_index_work().unwrap();
    assert_eq!(pending.len(), 1, "the engine must run its redactor before indexing restored bodies");
    assert_eq!(
        (pending[0].file_id, pending[0].version, pending[0].from_seq),
        (work.file_id, work.version, 0)
    );
    assert_eq!(records(dir.path(), key.path), ["old-sensitive-body"]);
    drop(writer);
    dir.close().unwrap();
}

#[test]
fn an_open_tail_block_is_copied_back_only_from_a_backup_holding_as_many_records() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    archive_record(&mut writer, "/a.jsonl", "a1");
    archive_record(&mut writer, "/c.jsonl", "c1");
    writer.back_up_if_due(DAY, room).unwrap();
    // The open tail block keeps its key as it grows: the backup's copy of /c holds fewer records.
    archive_record(&mut writer, "/c.jsonl", "c2");
    drop(writer);
    damage_block(dir.path(), "/a.jsonl", 0);
    damage_block(dir.path(), "/c.jsonl", 0);

    let offered = offer(dir.path(), ARCHIVE);
    assert_eq!(offered, Recovery { restore: None, dropped: vec![dropped("/c.jsonl")] });
    let recovered = recover(dir.path(), &dir.path().join(ARCHIVE), &offered, 2 * DAY).unwrap();
    assert_eq!((recovered.repaired, recovered.dropped), (1, 1));
    drop(Writer::open(dir.path()).unwrap());
    assert_eq!(records(dir.path(), "/a.jsonl"), ["a1"]);
    // The whole version goes, and the next sync reads the file again from its start.
    let reader = Reader::open(dir.path()).unwrap();
    let file = reader.file(FileKey { agent: "claude-code", path: "/c.jsonl" }).unwrap().unwrap();
    assert_eq!((file.version, file.record_count, file.cursor), (2, 0, crate::archive::empty_cursor()));
    assert!(reader.records(file.id, file.version, 0).unwrap().is_empty());
}

#[test]
fn a_block_unreadable_in_every_backup_drops_its_conversation_after_naming_it() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let prompt = Event::Prompt { text: "Fix the login page".into() };
    crate::query::tests::index(
        &mut writer,
        "/a.jsonl",
        FileRole::Main,
        &[crate::query::tests::record(1, prompt)],
    );
    archive_record(&mut writer, "/b.jsonl", "kept");
    drop(writer);
    damage_block(dir.path(), "/a.jsonl", 0);
    let writer = Writer::open(dir.path()).unwrap();
    writer.back_up_if_due(DAY, room).unwrap();
    drop(writer);

    let offered = offer(dir.path(), ARCHIVE);
    let named = DroppedFile {
        session_id: Some("s1".into()),
        first_prompt: Some("Fix the login page".into()),
        ..dropped("/a.jsonl")
    };
    assert_eq!(offered, Recovery { restore: None, dropped: vec![named] });
    recover(dir.path(), &dir.path().join(ARCHIVE), &offered, 2 * DAY).unwrap();
    assert!(records(dir.path(), "/a.jsonl").is_empty());
    assert_eq!(records(dir.path(), "/b.jsonl"), ["kept"]);
    // The agent no longer keeps the file, so the sync reads nothing of it: the index forgets the
    // conversation instead of listing what it held.
    let mut writer = Writer::open(dir.path()).unwrap();
    for work in writer.reader().pending_index_work().unwrap() {
        writer.apply_index(&work, &[], 0).unwrap();
    }
    assert_eq!(writer.reader().sessions(None, None, false, 10).unwrap().total, 0);
}

#[test]
fn a_dropped_sub_agent_file_leaves_its_conversation_listed() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let prompt = |text: &str| crate::query::tests::record(1, Event::Prompt { text: text.into() });
    crate::query::tests::index(&mut writer, "/a.jsonl", FileRole::Main, &[prompt("Fix the login page")]);
    crate::query::tests::index(
        &mut writer,
        "/a/agent-1.jsonl",
        FileRole::Sidechain,
        &[prompt("Read the form")],
    );
    drop(writer);
    damage_block(dir.path(), "/a/agent-1.jsonl", 0);

    let offered = offer(dir.path(), ARCHIVE);
    assert_eq!(offered.dropped.len(), 1);
    recover(dir.path(), &dir.path().join(ARCHIVE), &offered, DAY).unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    for work in writer.reader().pending_index_work().unwrap() {
        writer.apply_index(&work, &[], 0).unwrap();
    }
    let page = writer.reader().sessions(None, None, false, 10).unwrap();
    assert_eq!(page.sessions[0].first_prompt.as_deref(), Some("Fix the login page"));
}

#[test]
fn a_conversation_left_with_only_its_archived_copy_is_archived() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let prompt = |text: &str| crate::query::tests::record(1, Event::Prompt { text: text.into() });
    crate::query::tests::index(&mut writer, "/a.jsonl", FileRole::Main, &[prompt("Fix the login page")]);
    crate::query::tests::index(
        &mut writer,
        "/archived/a.jsonl",
        FileRole::Main,
        &[prompt("Fix the login page")],
    );
    writer.set_archived(FileKey { agent: "claude-code", path: "/archived/a.jsonl" }, true).unwrap();
    assert_eq!(writer.reader().sessions(None, None, false, 10).unwrap().total, 1, "one copy is current");
    drop(writer);
    damage_block(dir.path(), "/a.jsonl", 0);

    let offered = offer(dir.path(), ARCHIVE);
    recover(dir.path(), &dir.path().join(ARCHIVE), &offered, DAY).unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    for work in writer.reader().pending_index_work().unwrap() {
        writer.apply_index(&work, &[], 0).unwrap();
    }
    assert_eq!(writer.reader().sessions(None, None, false, 10).unwrap().total, 0);
    assert_eq!(writer.reader().sessions(None, None, true, 10).unwrap().total, 1, "the archived copy remains");
}

#[test]
fn an_archive_sqlite_cannot_read_goes_back_to_the_newest_backup_and_its_blocks_are_repaired() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    archive_record(&mut writer, "/a.jsonl", &big("sealed"));
    writer.back_up_if_due(DAY, room).unwrap();
    drop(writer);
    damage_block(dir.path(), "/a.jsonl", 0);
    let mut writer = Writer::open(dir.path()).unwrap();
    archive_record(&mut writer, "/b.jsonl", "after the damage");
    writer.back_up_if_due(2 * DAY, room).unwrap();
    archive_record(&mut writer, "/b.jsonl", "after the last backup");
    drop(writer);
    damage_page(&dir.path().join(ARCHIVE), "block");

    let offered = offer(dir.path(), ARCHIVE);
    assert_eq!(offered, Recovery { restore: Some(2 * DAY), dropped: Vec::new() });
    let recovered = recover(dir.path(), &dir.path().join(ARCHIVE), &offered, 3 * DAY).unwrap();
    assert_eq!((recovered.files, recovered.repaired), (vec![ARCHIVE], 1));
    assert!(recovered.kept.unwrap().join(ARCHIVE).is_file());
    assert!(!dir.path().join(INDEX).exists(), "the index is rebuilt from the restored archive");
    drop(Writer::open(dir.path()).unwrap());
    assert_eq!(records(dir.path(), "/a.jsonl"), [big("sealed")]);
    assert_eq!(records(dir.path(), "/b.jsonl"), ["after the damage"]);
}

#[test]
fn going_back_sets_newer_backups_aside_and_a_copy_must_be_of_the_same_file() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    archive_record(&mut writer, "/a.jsonl", &big("sealed"));
    writer.back_up_if_due(DAY, room).unwrap();
    archive_record(&mut writer, "/b.jsonl", "only in the newer backup");
    writer.back_up_if_due(2 * DAY, room).unwrap();
    drop(writer);
    // The newer backup fails its check; going back to the older one abandons its history, in
    // which file ids may come to name other files.
    let newer = dir.path().join(BACKUPS).join((2 * DAY).to_string());
    damage_page(&newer.join(ARCHIVE), "block");
    damage_page(&dir.path().join(ARCHIVE), "block");
    let offered = offer(dir.path(), ARCHIVE);
    assert_eq!(offered.restore, Some(DAY));
    let kept = recover(dir.path(), &dir.path().join(ARCHIVE), &offered, 3 * DAY).unwrap().kept.unwrap();
    assert!(!newer.exists());
    assert!(kept.join(BACKUPS).join((2 * DAY).to_string()).join(ARCHIVE).is_file(), "set aside, not deleted");

    // A backup's block with the same key under another path, and nothing else of the file the
    // two share, may belong to another file.
    damage_block(dir.path(), "/a.jsonl", 0);
    let older = dir.path().join(BACKUPS).join(DAY.to_string());
    let conn = Connection::open(older.join(ARCHIVE)).unwrap();
    conn.execute("UPDATE source_file SET path = '/other.jsonl' WHERE path = '/a.jsonl'", []).unwrap();
    drop(conn);
    assert_eq!(offer(dir.path(), ARCHIVE).dropped, [dropped("/a.jsonl")]);
}

#[test]
fn a_file_the_agent_moved_since_the_backup_is_repaired_from_it() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    archive_record(&mut writer, "/sessions/a.jsonl", &big("sealed"));
    archive_record(&mut writer, "/sessions/a.jsonl", "tail");
    writer.back_up_if_due(DAY, room).unwrap();
    // The agent archived the conversation, moving its file; the archive keeps its records.
    assert!(writer.move_file("claude-code", "/sessions/a.jsonl", "/archived/a.jsonl").unwrap());
    drop(writer);
    damage_block(dir.path(), "/archived/a.jsonl", 0);

    let offered = offer(dir.path(), ARCHIVE);
    assert_eq!(offered.dropped, [], "the tail both hold shows the backup's file is the same one");
    assert_eq!(recover(dir.path(), &dir.path().join(ARCHIVE), &offered, 2 * DAY).unwrap().repaired, 1);
    drop(Writer::open(dir.path()).unwrap());
    assert_eq!(records(dir.path(), "/archived/a.jsonl"), [big("sealed"), "tail".into()]);
}

#[test]
fn a_restore_interrupted_before_its_repair_is_offered_again_as_a_repair() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    archive_record(&mut writer, "/a.jsonl", &big("sealed"));
    writer.back_up_if_due(DAY, room).unwrap();
    drop(writer);
    damage_block(dir.path(), "/a.jsonl", 0);
    let writer = Writer::open(dir.path()).unwrap();
    writer.back_up_if_due(2 * DAY, room).unwrap();
    drop(writer);
    damage_page(&dir.path().join(ARCHIVE), "block");
    // The restore's file steps ran and the process ended before the blocks were repaired.
    let backup = dir.path().join(BACKUPS).join((2 * DAY).to_string());
    replace(dir.path(), 2 * DAY, &backup, &[ARCHIVE], 3 * DAY).unwrap();

    let offered = offer(dir.path(), ARCHIVE);
    assert_eq!(offered, Recovery { restore: None, dropped: Vec::new() });
    assert_eq!(recover(dir.path(), &dir.path().join(ARCHIVE), &offered, 4 * DAY).unwrap().repaired, 1);
    drop(Writer::open(dir.path()).unwrap());
    assert_eq!(records(dir.path(), "/a.jsonl"), [big("sealed")]);
}

#[test]
fn a_recovery_that_no_longer_matches_its_offer_changes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    archive_record(&mut writer, "/a.jsonl", &big("sealed"));
    writer.back_up_if_due(DAY, room).unwrap();
    drop(writer);
    damage_block(dir.path(), "/a.jsonl", 0);
    let offered = offer(dir.path(), ARCHIVE);
    // The only readable copy is gone before the user chose: the repair would now drop the file.
    let backup = dir.path().join(BACKUPS).join(DAY.to_string());
    let conn = Connection::open(backup.join(ARCHIVE)).unwrap();
    conn.execute("UPDATE block SET data = X'00010203'", []).unwrap();
    drop(conn);
    let archive = std::fs::read(dir.path().join(ARCHIVE)).unwrap();

    assert!(matches!(
        recover(dir.path(), &dir.path().join(ARCHIVE), &offered, 2 * DAY),
        Err(StoreError::RecoveryChanged)
    ));
    assert_eq!(std::fs::read(dir.path().join(ARCHIVE)).unwrap(), archive);
    let offered = offer(dir.path(), ARCHIVE);
    assert_eq!(offered.dropped, [dropped("/a.jsonl")]);
    assert_eq!(recover(dir.path(), &dir.path().join(ARCHIVE), &offered, 2 * DAY).unwrap().dropped, 1);
}

#[test]
fn a_log_left_by_an_interrupted_restore_is_moved_before_the_copy_takes_its_place() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    archive_record(&mut writer, "/a.jsonl", "backed up");
    writer.back_up_if_due(DAY, room).unwrap();
    drop(writer);
    // A restore stopped after moving the database and before its log.
    std::fs::remove_file(dir.path().join(ARCHIVE)).unwrap();
    std::fs::write(dir.path().join(format!("{ARCHIVE}-wal")), b"stale log").unwrap();

    let offered = offer(dir.path(), ARCHIVE);
    let kept = recover(dir.path(), &dir.path().join(ARCHIVE), &offered, 2 * DAY).unwrap().kept.unwrap();
    assert_eq!(std::fs::read(kept.join(format!("{ARCHIVE}-wal"))).unwrap(), b"stale log");
    assert!(!dir.path().join(format!("{ARCHIVE}-wal")).exists());
    drop(Writer::open(dir.path()).unwrap());
    assert_eq!(records(dir.path(), "/a.jsonl"), ["backed up"]);
}

#[test]
fn a_missing_settings_file_is_restored_alone() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    writer.finish_first_run(1).unwrap();
    archive_record(&mut writer, "/a.jsonl", "kept");
    writer.back_up_if_due(DAY, room).unwrap();
    archive_record(&mut writer, "/a.jsonl", "newer than the backup");
    drop(writer);
    std::fs::remove_file(dir.path().join(SETTINGS)).unwrap();
    assert!(matches!(Writer::open(dir.path()), Err(StoreError::Damaged { .. })));

    let offered = offer(dir.path(), SETTINGS);
    assert_eq!(offered.restore, Some(DAY));
    assert_eq!(recover(dir.path(), &dir.path().join(SETTINGS), &offered, 2 * DAY).unwrap().files, [SETTINGS]);
    let writer = Writer::open(dir.path()).unwrap();
    assert!(writer.reader().first_run_done().unwrap());
    drop(writer);
    assert_eq!(
        records(dir.path(), "/a.jsonl"),
        ["kept", "newer than the backup"],
        "the healthy archive keeps newer records"
    );
}

#[test]
fn a_restore_goes_to_the_newest_backup_that_passes_its_check_and_keeps_to_the_offer() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    archive_record(&mut writer, "/a.jsonl", "older");
    writer.back_up_if_due(DAY, room).unwrap();
    writer.back_up_if_due(2 * DAY, room).unwrap();
    drop(writer);
    damage_page(&dir.path().join(BACKUPS).join((2 * DAY).to_string()).join(ARCHIVE), "block");
    std::fs::write(dir.path().join(ARCHIVE), b"").unwrap();

    assert_eq!(restorable_backup(dir.path()).unwrap(), Some(DAY));
    let stale = Recovery { restore: Some(2 * DAY), dropped: Vec::new() };
    assert!(matches!(
        recover(dir.path(), &dir.path().join(ARCHIVE), &stale, 3 * DAY),
        Err(StoreError::RecoveryChanged)
    ));
    assert!(!dir.path().join(DAMAGED).exists());
    let offered = offer(dir.path(), ARCHIVE);
    assert_eq!(offered.restore, Some(DAY));
    recover(dir.path(), &dir.path().join(ARCHIVE), &offered, 3 * DAY).unwrap();
    drop(Writer::open(dir.path()).unwrap());
    assert_eq!(records(dir.path(), "/a.jsonl"), ["older"]);
}

#[test]
fn without_a_backup_only_a_repair_is_offered_and_nothing_moves_while_a_writer_runs() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    archive_record(&mut writer, "/a.jsonl", &big("sealed"));
    assert!(matches!(
        recover(dir.path(), &dir.path().join(ARCHIVE), &Recovery { restore: None, dropped: Vec::new() }, DAY),
        Err(StoreError::Locked(_))
    ));
    drop(writer);
    // Unreadable blocks can always be dropped and read again; a database SQLite cannot read needs
    // a backup.
    damage_block(dir.path(), "/a.jsonl", 0);
    assert_eq!(offer(dir.path(), ARCHIVE).dropped, [dropped("/a.jsonl")]);
    std::fs::write(dir.path().join(ARCHIVE), b"").unwrap();
    assert_eq!(recovery_offer(dir.path(), &dir.path().join(ARCHIVE)).unwrap(), None);
    assert!(matches!(
        recover(dir.path(), &dir.path().join(ARCHIVE), &Recovery { restore: None, dropped: Vec::new() }, DAY),
        Err(StoreError::NoBackup(_))
    ));
    assert!(dir.path().join(INDEX).exists());
    assert!(!dir.path().join(DAMAGED).exists());
}

#[test]
fn healthy_databases_are_left_alone_when_the_damage_was_elsewhere() {
    let dir = tempfile::tempdir().unwrap();
    let writer = Writer::open(dir.path()).unwrap();
    writer.back_up_if_due(DAY, room).unwrap();
    drop(writer);
    let archive = std::fs::read(dir.path().join(ARCHIVE)).unwrap();
    let reported = dir.path().join("profile-state");
    let offered = recovery_offer(dir.path(), &reported).unwrap().unwrap();
    assert_eq!(offered, Recovery { restore: None, dropped: Vec::new() });
    let recovered = recover(dir.path(), &reported, &offered, 2 * DAY).unwrap();
    assert_eq!(recovered, Recovered { files: Vec::new(), kept: None, repaired: 0, dropped: 0 });
    assert_eq!(std::fs::read(dir.path().join(ARCHIVE)).unwrap(), archive);
    assert!(dir.path().join(INDEX).exists());
}
