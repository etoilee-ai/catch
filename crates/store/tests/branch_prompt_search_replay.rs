mod index_replay;

use catch_domain::{Cursor, FileRole, Fingerprint};
use catch_store::{FileKey, Writer};
use index_replay::{index, previous_index, prompt};

#[test]
fn upgrading_indexes_archived_child_inputs_once_without_changing_main_thread_search() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    index(&mut writer, FileKey { agent: "test", path: "/main.jsonl" }, prompt("main input"));
    let cursor = Cursor {
        offset: 1,
        size: 1,
        modified: 0,
        compressed: false,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
    };
    writer
        .append(
            FileKey { agent: "test", path: "/child.jsonl" },
            FileRole::Sidechain,
            &cursor,
            &["{}".into()],
            1,
        )
        .unwrap();
    let child = prompt("child input");
    let work = writer.reader().pending_index_work().unwrap().remove(0);
    writer.apply_index(&work, &[(0, child.clone())], 1).unwrap();
    let source = writer.reader().matching_sessions("child").unwrap().remove(0).source;
    drop(writer);

    let old = previous_index(dir.path(), "20261209140000_branch_prompt_search");
    old.execute_batch("DROP TABLE child_prompt_fts").unwrap();
    drop(old);
    let mut writer = Writer::open(dir.path()).unwrap();
    assert!(writer.reader().matching_sessions("child").unwrap().is_empty());
    let work = writer.reader().pending_index_work().unwrap();
    assert_eq!(work.len(), 1);
    assert!(work[0].reset);
    writer.apply_index(&work[0], &[(0, child)], 1).unwrap();
    let found = writer.reader().matching_sessions("input").unwrap().remove(0);
    assert_eq!(found.matches, 2);
    assert_eq!(found.source, source);
    assert_eq!(writer.reader().search("input", 10).unwrap().len(), 1);
    drop(writer);
    let writer = Writer::open(dir.path()).unwrap();
    assert!(writer.reader().pending_index_work().unwrap().is_empty());
    drop(writer);
    dir.close().unwrap();
}
