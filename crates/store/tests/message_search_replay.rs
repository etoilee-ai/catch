mod index_replay;

use catch_domain::{Event, ParsedRecord};
use catch_store::{FileKey, Writer};

use index_replay::{index, previous_index, prompt};

/// An index from before `message_fts` holds conversations it can find only once their files are
/// indexed again from the archive, without reading the agents' files.
#[test]
fn upgrading_fills_the_message_index_from_the_archive() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let answered = ParsedRecord {
        events: vec![
            Event::Prompt { text: "why is the build slow".into() },
            Event::Reply { text: "the linker runs twice".into() },
        ],
        ..prompt("")
    };
    index(&mut writer, FileKey { agent: "claude-code", path: "/main.jsonl" }, answered.clone());
    assert_eq!(writer.reader().find_conversations("linker", 10, str::to_owned).unwrap().len(), 1);
    drop(writer);
    let old = previous_index(dir.path(), "20261207180000_message_search");
    old.execute_batch("DROP TABLE message_fts").unwrap();
    drop(old);

    let mut writer = Writer::open(dir.path()).unwrap();
    assert!(writer.reader().find_conversations("linker", 10, str::to_owned).unwrap().is_empty());
    let work = writer.reader().pending_index_work().unwrap();
    assert_eq!(work.len(), 1);
    assert!(work[0].reset, "the file is indexed again from its first record");
    assert_eq!(writer.reader().records(work[0].file_id, work[0].version, 0).unwrap().len(), 1);
    writer.apply_index(&work[0], &[(0, answered)], 1).unwrap();
    let found = writer.reader().find_conversations("linker", 10, str::to_owned).unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(writer.reader().search("build", 10).unwrap().len(), 1, "prompts are indexed once");
    drop(writer);

    let writer = Writer::open(dir.path()).unwrap();
    assert!(writer.reader().pending_index_work().unwrap().is_empty());
    drop(writer);
    dir.close().unwrap();
}
