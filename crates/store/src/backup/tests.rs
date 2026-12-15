use std::path::Path;

use catch_domain::FileRole;

use super::*;
use crate::query::tests::cursor;
use crate::{FileKey, Reader};

pub(crate) const DAY: Millis = BACKUP_INTERVAL;

/// A volume with more room than any backup needs.
pub(crate) fn room(_: &Path) -> std::io::Result<u64> {
    Ok(u64::MAX)
}

pub(crate) fn archive_record(writer: &mut Writer, path: &str, record: &str) {
    let key = FileKey { agent: "claude-code", path };
    writer.append(key, FileRole::Main, &cursor(), &[record.to_owned()], 1).unwrap();
}

pub(crate) fn records(dir: &Path, path: &str) -> Vec<String> {
    let reader = Reader::open(dir).unwrap();
    let file = reader.file(FileKey { agent: "claude-code", path }).unwrap().unwrap();
    reader.records(file.id, file.version, 0).unwrap().into_iter().map(|(_, record)| record).collect()
}

pub(crate) fn backups(dir: &Path) -> Vec<Millis> {
    let mut found = complete(&dir.join(BACKUPS)).unwrap();
    found.sort_unstable();
    found
}

#[test]
fn a_backup_is_written_once_a_day_and_the_newest_two_are_kept() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    archive_record(&mut writer, "/a.jsonl", "first");
    assert_eq!(
        writer.back_up_if_due(DAY, room).unwrap(),
        BackupRun::Written(Backup { at: DAY, blocks_readable: true })
    );
    assert_eq!(writer.back_up_if_due(2 * DAY - 1, room).unwrap(), BackupRun::NotDue);
    assert_eq!(
        writer.back_up_if_due(2 * DAY, room).unwrap(),
        BackupRun::Written(Backup { at: 2 * DAY, blocks_readable: true })
    );
    assert_eq!(
        writer.back_up_if_due(3 * DAY, room).unwrap(),
        BackupRun::Written(Backup { at: 3 * DAY, blocks_readable: true })
    );
    drop(writer);
    assert_eq!(backups(dir.path()), [2 * DAY, 3 * DAY]);
    let copy = dir.path().join(BACKUPS).join((3 * DAY).to_string());
    assert_eq!(records(dir.path(), "/a.jsonl"), ["first"]);
    recovery::inspect(&copy.join(ARCHIVE), schema::Db::Archive, true).unwrap();
    recovery::inspect(&copy.join(SETTINGS), schema::Db::Settings, true).unwrap();
}

#[test]
fn an_interrupted_backup_is_never_used_and_a_future_dated_one_is_replaced() {
    let dir = tempfile::tempdir().unwrap();
    let writer = Writer::open(dir.path()).unwrap();
    let root = dir.path().join(BACKUPS);
    std::fs::create_dir_all(root.join(format!("{PARTIAL}5"))).unwrap();
    std::fs::create_dir_all(root.join("7")).unwrap();
    assert_eq!(
        backups(dir.path()).last().copied(),
        None,
        "a directory without both databases is not a backup"
    );
    writer.back_up_if_due(10 * DAY, room).unwrap();
    // The clock was set back: the backup dated later must not block or outlive new ones.
    assert_eq!(
        writer.back_up_if_due(DAY, room).unwrap(),
        BackupRun::Written(Backup { at: DAY, blocks_readable: true })
    );
    drop(writer);
    assert_eq!(backups(dir.path()), [DAY]);
    assert!(!root.join(format!("{PARTIAL}5")).exists());
}

#[test]
fn excluding_discards_backups_and_kept_damaged_copies_while_including_keeps_the_copies() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let kept = dir.path().join(DAMAGED).join(DAY.to_string());
    std::fs::create_dir_all(&kept).unwrap();
    std::fs::write(kept.join(ARCHIVE), b"a damaged archive still holds conversations").unwrap();
    assert!(damaged_copies_kept(dir.path()).unwrap());

    writer.back_up_if_due(DAY, room).unwrap();
    writer.include_dir("/w/secret").unwrap();
    assert_eq!(backups(dir.path()).last().copied(), None, "a backup could restore the old list");
    assert!(damaged_copies_kept(dir.path()).unwrap(), "including deletes no conversation");

    writer.back_up_if_due(DAY, room).unwrap();
    writer.exclude_dir("/w/secret", 0).unwrap();
    assert_eq!(backups(dir.path()).last().copied(), None);
    assert!(!damaged_copies_kept(dir.path()).unwrap());
    // Nothing to discard is not an error.
    writer.exclude_dir("/w/other", 0).unwrap();
}

#[test]
fn a_backup_holding_an_undecodable_block_is_marked_and_the_newest_readable_one_is_kept() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    archive_record(&mut writer, "/a.jsonl", "before the damage");
    writer.back_up_if_due(DAY, room).unwrap();
    drop(writer);
    // A block SQLite stores intact but Catch cannot decode passes quick_check.
    let conn = rusqlite::Connection::open(dir.path().join(ARCHIVE)).unwrap();
    conn.execute("UPDATE block SET sealed = 1, data = X'00010203'", []).unwrap();
    drop(conn);
    recovery::inspect(&dir.path().join(ARCHIVE), schema::Db::Archive, true).unwrap();
    let writer = Writer::open(dir.path()).unwrap();
    // Backups go on for the other conversations, marked, and the readable one is kept however
    // many newer ones there are: it holds the only readable copy of that block.
    for day in [3, 4, 5] {
        assert_eq!(
            writer.back_up_if_due(day * DAY, room).unwrap(),
            BackupRun::Written(Backup { at: day * DAY, blocks_readable: false })
        );
    }
    drop(writer);
    assert_eq!(backups(dir.path()), [DAY, 4 * DAY, 5 * DAY]);
}

#[test]
fn a_due_backup_waits_for_room_and_leaves_the_backups_there_are() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    archive_record(&mut writer, "/a.jsonl", "first");
    writer.back_up_if_due(DAY, room).unwrap();
    let copy = |file| std::fs::metadata(dir.path().join(file)).unwrap().len();
    let wal =
        |file: &str| std::fs::metadata(dir.path().join(format!("{file}-wal"))).map_or(0, |meta| meta.len());
    let databases = copy(ARCHIVE) + wal(ARCHIVE) + copy(SETTINGS) + wal(SETTINGS);
    let needed = databases + MIN_MARGIN;
    let tight = |_: &Path| Ok(needed - 1);
    assert_eq!(
        writer.back_up_if_due(2 * DAY, tight).unwrap(),
        BackupRun::LowSpace { available: needed - 1, needed }
    );
    assert_eq!(backups(dir.path()), [DAY], "the backup there was stays, and none is added");
    let entries = std::fs::read_dir(dir.path().join(BACKUPS)).unwrap().count();
    assert_eq!(entries, 1, "nothing half-copied is left behind");
    let exact = |_: &Path| Ok(needed);
    assert_eq!(
        writer.back_up_if_due(2 * DAY, exact).unwrap(),
        BackupRun::Written(Backup { at: 2 * DAY, blocks_readable: true })
    );
    drop(writer);
    assert_eq!(backups(dir.path()), [DAY, 2 * DAY]);
}

#[test]
fn explicit_purge_preserves_unrelated_files_beside_backups() {
    let dir = tempfile::tempdir().unwrap();
    let writer = Writer::open(dir.path()).unwrap();
    writer.back_up_if_due(DAY, room).unwrap();
    let copy = dir.path().join(BACKUPS).join(DAY.to_string());
    let notes = copy.join("notes.md");
    fs::write(&notes, "mine").unwrap();
    writer.discard_backups_and_damaged().unwrap();
    assert!(!copy.join(ARCHIVE).exists());
    assert_eq!(fs::read_to_string(notes).unwrap(), "mine");
}
