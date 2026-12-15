use super::*;
use serde_json::{Value, json};

struct BranchParser;

impl SourceParser for BranchParser {
    fn parse_version(&self) -> u32 {
        1
    }

    fn parse(&self, record: &str) -> ParsedRecord {
        let value: Value = serde_json::from_str(record).unwrap();
        ParsedRecord {
            session_id: value["session"].as_str().map(str::to_owned),
            at: value["at"].as_i64(),
            events: value["input"]
                .as_str()
                .map(|text| catch_domain::Event::Prompt { text: text.into() })
                .into_iter()
                .chain(
                    value["title"]
                        .as_str()
                        .map(|text| catch_domain::Event::SessionTitle { text: text.into(), manual: true }),
                )
                .collect(),
            git_branch: value["git_branch"].as_str().map(str::to_owned),
            ..ParsedRecord::default()
        }
    }

    fn history(&self, record: &str, id: &str) -> Vec<HistoryItem> {
        let value: Value = serde_json::from_str(record).unwrap();
        if let Some(text) = value["input"].as_str() {
            return vec![catch_source::history::item(id, ChatKind::User, text.into())];
        }
        if let Some(text) = value["text"].as_str() {
            let mut row = catch_source::history::item(id, ChatKind::Assistant, text.into());
            if value["rich"] == true {
                catch_source::history::detail(&mut row, &value["text"]);
            }
            return vec![row];
        }
        Vec::new()
    }

    fn history_branch_origin(&self, record: &str) -> Option<HistoryBranchOrigin> {
        let value: Value = serde_json::from_str(record).ok()?;
        Some(HistoryBranchOrigin {
            id: value["child"].as_str()?.into(),
            session_id: value["session"].as_str()?.into(),
            label: value["label"].as_str().map(str::to_owned),
        })
    }
}

#[test]
fn project_search_selects_only_inputs_reachable_through_history_relationships() {
    let dir = tempfile::tempdir().unwrap();
    let adapters = [SourceAdapter {
        id: AgentId("test".into()),
        name: "Test".into(),
        reader: Box::new(ReaderStub),
        parser: Box::new(BranchParser),
        resume: None,
        setup: SETUP,
    }];
    let mut writer = catch_store::Writer::open(&dir.path().join("store")).unwrap();
    let main = [json!({"session":"parent", "input":"needle main", "title":"needle titleonly", "at":10})];
    recorded(&mut writer, &dir.path().join("main.jsonl"), FileRole::Main, &main, &main);
    let unlinked = [json!({"session":"parent", "input":"needle unreachable titleonly", "at":30})];
    recorded(&mut writer, &dir.path().join("unlinked.jsonl"), FileRole::Sidechain, &unlinked, &unlinked);
    let find =
        |reader: &catch_store::Reader, query| crate::search::conversations(&adapters, reader, query).unwrap();
    let found = find(writer.reader(), "needle");
    assert_eq!(found[0].matches, 1);
    assert_eq!(found[0].title_highlights, [(0, 6)]);
    assert_eq!(found[0].source.as_ref().unwrap().text, "needle main");
    assert!(find(writer.reader(), "unreachable").is_empty());
    let title_only = find(writer.reader(), "titleonly");
    assert_eq!(title_only[0].matches, 0);
    assert_eq!(title_only[0].title_highlights, [(7, 16)]);
    assert!(title_only[0].source.is_none());

    let linked = [
        json!({"session":"parent", "child":"worker", "label":"Worker"}),
        json!({"input":"needle child", "at":20}),
    ];
    recorded(&mut writer, &dir.path().join("child.jsonl"), FileRole::Sidechain, &linked, &linked);
    let found = find(writer.reader(), "needle");
    assert_eq!(found[0].matches, 2);
    assert_eq!(found[0].title_highlights, [(0, 6)]);
    let source = found[0].source.as_ref().unwrap();
    assert_eq!(source.text, "needle child");
    assert_eq!(source.branch.as_ref().unwrap().id, "worker");
    assert!(source.record_id.starts_with(&source.branch.as_ref().unwrap().record_prefix));

    // Duplicate identities are unreadable in history and must not displace the main hit either.
    recorded(&mut writer, &dir.path().join("duplicate.jsonl"), FileRole::Sidechain, &linked, &linked);
    let found = find(writer.reader(), "needle");
    assert_eq!(found[0].matches, 1);
    assert_eq!(found[0].source.as_ref().unwrap().text, "needle main");
    assert!(found[0].source.as_ref().unwrap().branch.is_none());
    drop(writer);
    dir.close().unwrap();
}

#[test]
fn main_only_and_title_only_search_never_decode_unrelated_children() {
    struct NoBranchReads;
    impl SourceParser for NoBranchReads {
        fn parse_version(&self) -> u32 {
            1
        }
        fn parse(&self, record: &str) -> ParsedRecord {
            BranchParser.parse(record)
        }
        fn history_branch_origin(&self, _: &str) -> Option<HistoryBranchOrigin> {
            panic!("a search without child input matches must not decode child archives")
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let mut writer = catch_store::Writer::open(&dir.path().join("store")).unwrap();
    let main = [json!({"session":"parent", "input":"mainneedle", "title":"titleneedle", "at":10})];
    recorded(&mut writer, &dir.path().join("main.jsonl"), FileRole::Main, &main, &main);
    let child = [json!({"session":"parent", "child":"worker"}), json!({"input":"unrelated work", "at":20})];
    recorded(&mut writer, &dir.path().join("child.jsonl"), FileRole::Sidechain, &child, &child);
    let adapters = [SourceAdapter {
        id: AgentId("test".into()),
        name: "Test".into(),
        reader: Box::new(ReaderStub),
        parser: Box::new(NoBranchReads),
        resume: None,
        setup: SETUP,
    }];
    for query in ["mainneedle", "titleneedle"] {
        let found = crate::search::conversations(&adapters, writer.reader(), query).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].matches, u32::from(query == "mainneedle"));
    }
    drop(writer);
    dir.close().unwrap();
}

#[test]
fn search_keeps_branch_identity_and_matching_input_on_the_same_snapshot() {
    use std::sync::{Mutex, atomic::AtomicBool, mpsc};
    use std::time::Duration;
    struct ReplacingParser {
        replace: mpsc::SyncSender<()>,
        done: Mutex<mpsc::Receiver<()>>,
        first: AtomicBool,
    }
    impl SourceParser for ReplacingParser {
        fn parse_version(&self) -> u32 {
            1
        }
        fn parse(&self, record: &str) -> ParsedRecord {
            BranchParser.parse(record)
        }
        fn history_branch_origin(&self, record: &str) -> Option<HistoryBranchOrigin> {
            let origin = BranchParser.history_branch_origin(record);
            if self.first.swap(false, Ordering::SeqCst) {
                self.replace.send(()).unwrap();
                self.done.lock().unwrap().recv_timeout(Duration::from_secs(10)).unwrap();
            }
            origin
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let store = dir.path().join("store");
    let child_path = dir.path().join("child.jsonl");
    let mut writer = catch_store::Writer::open(&store).unwrap();
    let main = [json!({"session":"parent", "input":"needle main", "at":10})];
    recorded(&mut writer, &dir.path().join("main.jsonl"), FileRole::Main, &main, &main);
    let before =
        [json!({"session":"parent", "child":"worker-before"}), json!({"input":"needle before", "at":20})];
    recorded(&mut writer, &child_path, FileRole::Sidechain, &before, &before);
    let reader = catch_store::Reader::open(&store).unwrap();
    let (replace, requested) = mpsc::sync_channel(1);
    let (done, finished) = mpsc::sync_channel(1);
    let worker = std::thread::spawn(move || {
        requested.recv_timeout(Duration::from_secs(10)).unwrap();
        let after =
            [json!({"session":"parent", "child":"worker-after"}), json!({"input":"needle after", "at":30})];
        let lines = after.iter().map(Value::to_string).collect::<Vec<_>>();
        let wire = lines.join("\n") + "\n";
        std::fs::write(&child_path, &wire).unwrap();
        let size = wire.len() as u64;
        let cursor = Cursor {
            offset: size,
            size,
            modified: 2,
            compressed: false,
            fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
        };
        writer
            .replace(
                catch_store::FileKey { agent: "test", path: child_path.to_str().unwrap() },
                FileRole::Sidechain,
                &cursor,
                &lines,
                1,
            )
            .unwrap();
        let work = writer.reader().pending_index_work().unwrap().remove(0);
        let parsed = (0..).zip(lines.iter().map(|line| BranchParser.parse(line))).collect::<Vec<_>>();
        writer.apply_index(&work, &parsed, lines.len() as u64).unwrap();
        done.send(()).unwrap();
        drop(writer);
    });
    let adapters = [SourceAdapter {
        id: AgentId("test".into()),
        name: "Test".into(),
        reader: Box::new(ReaderStub),
        parser: Box::new(ReplacingParser {
            replace,
            done: Mutex::new(finished),
            first: AtomicBool::new(true),
        }),
        resume: None,
        setup: SETUP,
    }];
    let first = crate::search::conversations(&adapters, &reader, "needle").unwrap();
    worker.join().unwrap();
    let first = first[0].source.as_ref().unwrap();
    assert_eq!(first.text, "needle before");
    assert_eq!(first.branch.as_ref().unwrap().id, "worker-before");
    let next = crate::search::conversations(&adapters, &reader, "needle").unwrap();
    let next = next[0].source.as_ref().unwrap();
    assert_eq!(next.text, "needle after");
    assert_eq!(next.branch.as_ref().unwrap().id, "worker-after");
    drop(reader);
    dir.close().unwrap();
}

fn recorded(
    writer: &mut catch_store::Writer,
    path: &Path,
    role: FileRole,
    raw: &[Value],
    archived: &[Value],
) {
    let wire = raw.iter().map(Value::to_string).collect::<Vec<_>>().join("\n") + "\n";
    std::fs::write(path, &wire).unwrap();
    let size = wire.len() as u64;
    let cursor = Cursor {
        offset: size,
        size,
        modified: 1,
        compressed: false,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
    };
    let lines = archived.iter().map(Value::to_string).collect::<Vec<_>>();
    writer
        .append(
            catch_store::FileKey { agent: "test", path: path.to_str().unwrap() },
            role,
            &cursor,
            &lines,
            1,
        )
        .unwrap();
    let [work] = &writer.reader().pending_index_work().unwrap()[..] else { panic!("one indexed file") };
    let records: Vec<_> = (0..).zip(lines.iter().map(|line| BranchParser.parse(line))).collect();
    writer.apply_index(work, &records, lines.len() as u64).unwrap();
}

#[test]
fn child_history_and_lazy_details_are_scoped_to_proven_indexed_relationships() {
    let dir = tempfile::tempdir().unwrap();
    let main = dir.path().join("main.jsonl");
    let other = dir.path().join("other.jsonl");
    let child = dir.path().join("one.jsonl");
    let sibling = dir.path().join("two.jsonl");
    let unproven = dir.path().join("unproven.jsonl");
    let mut writer = catch_store::Writer::open(&dir.path().join("store")).unwrap();
    let root = [json!({"session":"parent", "git_branch":"topic", "text":"Parent answer"})];
    recorded(&mut writer, &main, FileRole::Main, &root, &root);
    writer.set_archived(catch_store::FileKey { agent: "test", path: main.to_str().unwrap() }, true).unwrap();
    let outside = [json!({"session":"outside"})];
    recorded(&mut writer, &other, FileRole::Main, &outside, &outside);
    let unknown = [json!({"session":"parent", "text":"No source relationship"})];
    recorded(&mut writer, &unproven, FileRole::Sidechain, &unknown, &unknown);
    let header = json!({"session":"parent", "child":"worker-1", "label":"Reader"});
    let source = [header.clone(), json!({"text":"Child output", "rich":true})];
    let scrubbed = [header, json!({"text":"Child archive"})];
    recorded(&mut writer, &child, FileRole::Sidechain, &source, &scrubbed);
    let other_child = [
        json!({"session":"parent", "child":"worker-2"}),
        json!({"text":"Different child's output", "rich":true}),
    ];
    recorded(&mut writer, &sibling, FileRole::Sidechain, &other_child, &other_child);
    let adapters = [SourceAdapter {
        id: AgentId("test".into()),
        name: "Test".into(),
        reader: Box::new(ReaderStub),
        parser: Box::new(BranchParser),
        resume: None,
        setup: SETUP,
    }];
    let parent = read_scoped(&adapters, writer.reader(), "test", "parent", None).unwrap();
    assert_eq!(parent.entries.iter().map(|entry| entry.text.as_str()).collect::<Vec<_>>(), ["Parent answer"]);
    assert_eq!(parent.git_branch.as_deref(), Some("topic"));
    assert_eq!(parent.archived, Some(true));
    assert!(parent.source_available);
    let [link, other_link] = &parent.branches[..] else { panic!("two explicitly linked children") };
    assert_eq!((link.id.as_str(), link.label.as_deref()), ("worker-1", Some("Reader")));
    let linked = read_scoped(&adapters, writer.reader(), "test", "parent", Some(&link.id)).unwrap();
    assert!(linked.source_available);
    assert!(linked.branches.is_empty());
    assert!(linked.git_branch.is_none());
    assert!(linked.archived.is_none());
    let source_id = &linked.entries[0].id;
    let logical_id = source_id.splitn(8, '/').nth(7).unwrap();
    assert!(logical_id.starts_with(&link.record_prefix));
    assert!(!logical_id.starts_with(&other_link.record_prefix));
    assert!(detail_scoped(&adapters, writer.reader(), "test", "parent", source_id, None).is_err());
    assert!(
        detail_scoped(&adapters, writer.reader(), "test", "parent", source_id, Some(&other_link.id)).is_err()
    );
    assert!(detail_scoped(&adapters, writer.reader(), "test", "outside", source_id, Some(&link.id)).is_err());
    assert!(read_scoped(&adapters, writer.reader(), "test", "outside", Some(&link.id)).is_err());
    assert_eq!(
        detail_scoped(&adapters, writer.reader(), "test", "parent", source_id, Some(&link.id)).unwrap().raw,
        "Child output"
    );

    let wire = std::fs::read_to_string(&child).unwrap();
    std::fs::write(&child, wire.replace("worker-1", "worker-2")).unwrap();
    assert!(detail_scoped(&adapters, writer.reader(), "test", "parent", source_id, Some(&link.id)).is_err());
    std::fs::remove_file(&child).unwrap();
    let linked = read_scoped(&adapters, writer.reader(), "test", "parent", Some(&link.id)).unwrap();
    assert!(!linked.source_available);
    assert_eq!(linked.entries[0].text, "Child archive");
    assert_eq!(linked.entries[0].detail_bytes, 0);
    assert!(read_scoped(&adapters, writer.reader(), "test", "parent", None).unwrap().source_available);
}
