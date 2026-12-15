mod index_replay;

use catch_domain::{ChatReplyStage, Event, ParsedRecord};
use catch_store::{FileKey, Writer};
use index_replay::{index, previous_index, prompt};

#[test]
fn a_legacy_message_stays_unknown_until_the_adapter_replays_it() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let key = FileKey { agent: "test", path: "/main.jsonl" };
    let mut record = ParsedRecord { events: vec![Event::Reply { text: "result".into() }], ..prompt("") };
    index(&mut writer, key, record.clone());
    drop(writer);
    let old = previous_index(dir.path(), "20261212060000_reply_stage");
    old.execute_batch("ALTER TABLE message DROP COLUMN reply_stage").unwrap();
    drop(old);
    let mut writer = Writer::open(dir.path()).unwrap();
    assert_eq!(writer.reader().markdown_messages("test", "s1").unwrap()[0].1, None);
    writer.reparse_on_parser_change("test", 1).unwrap();
    writer.reparse_on_parser_change("test", 2).unwrap();
    let work = writer.reader().pending_index_work().unwrap().remove(0);
    record.reply_stage = Some(ChatReplyStage::Final);
    writer.apply_index(&work, &[(0, record)], 1).unwrap();
    let rows = writer.reader().markdown_messages("test", "s1").unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].1, Some(ChatReplyStage::Final));
    drop(writer);
    dir.close().unwrap();
}
