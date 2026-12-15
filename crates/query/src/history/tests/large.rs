use super::*;
use std::io::Write;

#[test]
fn readable_history_and_details_after_64_mib_keep_the_source() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("session.jsonl");
    let mut file = std::fs::File::create(&path).unwrap();
    let padding = vec![b' '; 1024 * 1024];
    for _ in 0..65 {
        file.write_all(&padding).unwrap();
        file.write_all(b"\n").unwrap();
    }
    file.write_all(b"tail-output\n").unwrap();
    drop(file);
    let (writer, adapters) = indexed(dir.path(), &path, Parser(Arc::new(AtomicUsize::new(0))));
    let history = read(&adapters, writer.reader(), "test", "s").unwrap();
    assert!(history.source_available, "a readable large source must not fall back to archive");
    assert!(history.notice.is_none());
    assert_eq!(history.entries.len(), 1);
    let entry = &history.entries[0];
    assert_eq!(detail(&adapters, writer.reader(), "test", "s", &entry.id).unwrap().raw, "tail-output");
    drop(writer);
    dir.close().unwrap();
}

pub(super) fn indexed(
    dir: &Path,
    path: &Path,
    parser: impl SourceParser + 'static,
) -> (catch_store::Writer, [SourceAdapter; 1]) {
    let mut writer = catch_store::Writer::open(&dir.join("store")).unwrap();
    let cursor = Cursor {
        offset: 0,
        size: 0,
        modified: 0,
        compressed: false,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
    };
    writer
        .append(
            catch_store::FileKey { agent: "test", path: path.to_str().unwrap() },
            FileRole::Main,
            &cursor,
            &["archived".into()],
            1,
        )
        .unwrap();
    let work = writer.reader().pending_index_work().unwrap().remove(0);
    writer.apply_index(&work, &[(0, parser.parse("archived"))], 1).unwrap();
    let adapters = [SourceAdapter {
        id: AgentId("test".into()),
        name: "Test".into(),
        reader: Box::new(ReaderStub),
        parser: Box::new(parser),
        resume: None,
        setup: SETUP,
    }];
    (writer, adapters)
}

#[test]
fn lossy_utf8_keeps_raw_offsets_details_and_incomplete_tails() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.jsonl");
    std::fs::write(&path, b"before\r\n\n\xff-output\r\nafter\npartial").unwrap();
    let (writer, adapters) = indexed(dir.path(), &path, Parser(Arc::new(AtomicUsize::new(0))));
    let history = read(&adapters, writer.reader(), "test", "s").unwrap();
    assert!(history.notice.is_none());
    assert_eq!(history.entries.len(), 3);
    for (entry, expected) in history.entries.iter().zip(["before", "\u{fffd}-output", "after"]) {
        assert_eq!(detail(&adapters, writer.reader(), "test", "s", &entry.id).unwrap().raw, expected);
    }
    drop(writer);
    dir.close().unwrap();
}

#[test]
fn history_notice_ui_contract_keeps_sequences_and_does_not_claim_missing_content() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.jsonl");
    let mut file = std::fs::File::create(&path).unwrap();
    file.write_all(b"before\n").unwrap();
    let block = vec![b'x'; 1024 * 1024];
    for _ in 0..65 {
        file.write_all(&block).unwrap();
    }
    file.write_all(b"\n \nnext\n").unwrap();
    for _ in 0..65 {
        file.write_all(&block).unwrap();
    }
    drop(file);
    let (writer, adapters) = indexed(dir.path(), &path, Parser(Arc::new(AtomicUsize::new(0))));
    let history = read(&adapters, writer.reader(), "test", "s").unwrap();
    assert!(history.source_available);
    assert_eq!(history.entries.len(), 3, "incomplete oversized tail is not a record");
    let skipped = &history.entries[1];
    assert_eq!(skipped.kind, ChatKind::Notice);
    assert_eq!(skipped.unavailable_bytes, 0);
    let actual = serde_json::to_value(skipped).unwrap();
    let contract =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/ui-contract/history-notice.json");
    if std::env::var_os("UPDATE_UI_CONTRACT").is_some() {
        std::fs::write(&contract, serde_json::to_string_pretty(&actual).unwrap() + "\n").unwrap();
    }
    let expected: serde_json::Value = serde_json::from_slice(&std::fs::read(contract).unwrap()).unwrap();
    assert_eq!(
        actual, expected,
        "regenerate with UPDATE_UI_CONTRACT=1 cargo test -p catch-query history_notice_ui_contract"
    );

    assert!(skipped.status.is_empty());
    assert!(matches!(skipped.notice, Some(catch_domain::ChatEntryNotice::RecordTooLarge { .. })));
    assert!(history.entries[2].id.contains("/2/"));
    assert_eq!(detail(&adapters, writer.reader(), "test", "s", &history.entries[2].id).unwrap().raw, "next");
    drop(writer);
    dir.close().unwrap();
}

#[test]
fn compressed_large_history_is_not_bounded_by_compressed_size_and_failed_frames_are_atomic() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.jsonl.zst");
    let file = std::fs::File::create(&path).unwrap();
    let mut encoder = zstd::stream::write::Encoder::new(file, 1).unwrap();
    let block = vec![b' '; 1024 * 1024];
    encoder.write_all(b"before\n").unwrap();
    for _ in 0..65 {
        encoder.write_all(&block).unwrap();
        encoder.write_all(b"\n").unwrap();
    }
    encoder.write_all(b"tail-output\n").unwrap();
    encoder.finish().unwrap();
    let (writer, adapters) = indexed(dir.path(), &path, Parser(Arc::new(AtomicUsize::new(0))));
    let history = read(&adapters, writer.reader(), "test", "s").unwrap();
    assert!(history.source_available);
    assert_eq!(history.entries.len(), 2);
    assert_eq!(
        detail(&adapters, writer.reader(), "test", "s", &history.entries[1].id).unwrap().raw,
        "tail-output"
    );
    let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
    file.write_all(b"not a zstd frame").unwrap();
    drop(file);
    let failed = read(&adapters, writer.reader(), "test", "s").unwrap();
    assert!(!failed.source_available);
    assert!(failed.notice.is_some());
    assert_eq!(failed.entries.len(), 1);
    assert_eq!(failed.entries[0].text, "archived");
    drop(writer);
    dir.close().unwrap();
}

struct BudgetParser;
impl SourceParser for BudgetParser {
    fn parse_version(&self) -> u32 {
        1
    }
    fn parse(&self, _: &str) -> ParsedRecord {
        ParsedRecord { session_id: Some("s".into()), cwd: Some("/work".into()), ..Default::default() }
    }
    fn history(&self, record: &str, _: &str) -> Vec<HistoryItem> {
        let (id, call) = if record.contains('1') {
            ("tool-1", record.starts_with("call"))
        } else {
            ("tool-2", record.starts_with("call"))
        };
        let mut item = catch_source::history::item(
            id,
            ChatKind::Tool,
            if call { "x".repeat(20 * 1024 * 1024) } else { "done".into() },
        );
        if call {
            item.entry.title = "Run".into();
            item.entry.paths = vec!["result.txt".into()];
        }
        vec![item]
    }
}

#[test]
fn returned_budget_is_checked_after_replacements_within_and_across_files() {
    for separate_files in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.jsonl");
        std::fs::write(
            &path,
            if separate_files { "call1\ncall2\n" } else { "call1\ncall2\nresult1\nresult2\n" },
        )
        .unwrap();
        let (mut writer, adapters) = indexed(dir.path(), &path, BudgetParser);
        if separate_files {
            let second = dir.path().join("b.jsonl");
            std::fs::write(&second, "result1\nresult2\n").unwrap();
            let cursor = Cursor {
                offset: 0,
                size: 0,
                modified: 0,
                compressed: false,
                fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
            };
            writer
                .append(
                    catch_store::FileKey { agent: "test", path: second.to_str().unwrap() },
                    FileRole::Main,
                    &cursor,
                    &["result1".into()],
                    1,
                )
                .unwrap();
            let work = writer.reader().pending_index_work().unwrap().remove(0);
            writer.apply_index(&work, &[(0, BudgetParser.parse("result1"))], 1).unwrap();
        }
        let result = read(&adapters, writer.reader(), "test", "s").unwrap();
        assert_eq!(result.entries.len(), 2);
        for entry in &result.entries {
            assert_eq!(entry.title, "Run");
            assert_eq!(entry.paths, ["result.txt"]);
            assert_eq!(entry.text, "done");
        }
        std::fs::write(&path, "call1\ncall2\n").unwrap();
        if !separate_files {
            assert!(matches!(
                read(&adapters, writer.reader(), "test", "s"),
                Err(super::super::HistoryError::Unavailable(catch_domain::HistoryIssue::ReadLimit))
            ));
        }
        drop(writer);
        dir.close().unwrap();
    }
}
