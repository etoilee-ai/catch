mod index_replay;

use catch_domain::ParsedRecord;
use catch_store::{FileKey, Writer};

use index_replay::{index, previous_index, prompt};

#[test]
fn reminder_upgrade_replays_affected_archives_once() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    index(
        &mut writer,
        FileKey { agent: "claude-code", path: "/wrapped.jsonl" },
        // The indexed text joins the archive's separate worktree and human text blocks.
        prompt(concat!(
            "<system-reminder>\nYou are operating in a git worktree.\n",
            "Worktree path: /projects/demo\nWorktree name: demo\n</system-reminder>\n\n问题"
        )),
    );
    let healthy = ParsedRecord { at: Some(20), ..prompt("保留原文") };
    index(&mut writer, FileKey { agent: "claude-code", path: "/healthy.jsonl" }, healthy);
    drop(writer);
    drop(previous_index(dir.path(), "20261125000000_system_reminder_prompts"));

    let mut writer = Writer::open(dir.path()).unwrap();
    let work = writer.reader().pending_index_work().unwrap();
    assert_eq!(work.len(), 1, "replay the affected archive without rereading source files");
    let pending = &work[0];
    assert_eq!(pending.path, "/wrapped.jsonl");
    assert!(pending.reset);
    assert_eq!(pending.from_seq, 0);
    assert_eq!(writer.reader().records(pending.file_id, pending.version, 0).unwrap().len(), 1);
    writer.apply_index(pending, &[(0, prompt("问题"))], 1).unwrap();
    assert!(writer.reader().search("system-reminder", 10).unwrap().is_empty());
    drop(writer);

    let writer = Writer::open(dir.path()).unwrap();
    assert!(writer.reader().pending_index_work().unwrap().is_empty());
    drop(writer);
    dir.close().unwrap();
}
