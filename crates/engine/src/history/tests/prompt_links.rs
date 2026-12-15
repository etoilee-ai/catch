use super::*;
use catch_domain::Event;
use catch_store::{FileKey, Writer};

struct PromptParser;

impl SourceParser for PromptParser {
    fn parse_version(&self) -> u32 {
        1
    }

    fn parse(&self, record: &str) -> ParsedRecord {
        ParsedRecord {
            session_id: Some("s".into()),
            events: vec![Event::Prompt { text: record.into() }],
            ..Default::default()
        }
    }
}

#[test]
fn repeated_prompts_keep_distinct_record_ids_in_source_and_archive() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("session.jsonl");
    let raw = "same prompt\r\n \t\r\nsame prompt\r\n";
    std::fs::write(&path, raw).unwrap();
    let mut writer = Writer::open(&dir.path().join("store")).unwrap();
    let size = raw.len() as u64;
    let cursor = Cursor {
        offset: size,
        size,
        modified: 1,
        compressed: false,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
    };
    let lines = ["same prompt".to_owned(), "same prompt".to_owned()];
    writer
        .append(FileKey { agent: "test", path: path.to_str().unwrap() }, FileRole::Main, &cursor, &lines, 1)
        .unwrap();
    let [work] = &writer.reader().pending_index_work().unwrap()[..] else { panic!("one indexed file") };
    let records: Vec<_> = (0..).zip(lines.iter().map(|line| PromptParser.parse(line))).collect();
    writer.apply_index(work, &records, 2).unwrap();
    let adapters = [SourceAdapter {
        id: AgentId("test".into()),
        name: "Test".into(),
        reader: Box::new(ReaderStub),
        parser: Box::new(PromptParser),
        resume: None,
        setup: crate::test_support::SETUP,
    }];
    let reader = writer.reader();
    let prompts = crate::prompts::my_prompts(reader).unwrap().prompts;
    assert_ne!(prompts[0].record_id, prompts[1].record_id);
    let ids: Vec<_> = prompts.iter().rev().map(|prompt| format!("{}/0", prompt.record_id)).collect();
    let source = read(&adapters, reader, "test", "s").unwrap();
    assert!(source.source_available);
    assert!(source.entries.iter().map(|entry| &entry.id).eq(&ids));
    std::fs::remove_file(path).unwrap();
    let archive = read(&adapters, reader, "test", "s").unwrap();
    assert!(!archive.source_available);
    assert!(archive.entries.iter().map(|entry| &entry.id).eq(&ids));
}
