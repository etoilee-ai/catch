use super::*;
use catch_source::{HistoryNeighbors, HistoryRecord};

struct Combined {
    parses: Arc<AtomicUsize>,
    projections: Arc<AtomicUsize>,
}

impl SourceParser for Combined {
    fn parse_version(&self) -> u32 {
        1
    }

    fn parse(&self, record: &str) -> ParsedRecord {
        self.parses.fetch_add(1, Ordering::Relaxed);
        ParsedRecord {
            session_id: Some(if record == "foreign" { "other" } else { "s" }.into()),
            cwd: Some("/work".into()),
            at: Some(42),
            ..Default::default()
        }
    }

    fn history(&self, record: &str, id: &str) -> Vec<HistoryItem> {
        vec![catch_source::history::item(id, ChatKind::User, record.into())]
    }

    fn history_record(&self, record: &str, id: &str, _: &str, _: HistoryNeighbors<'_>) -> HistoryRecord {
        self.projections.fetch_add(1, Ordering::Relaxed);
        HistoryRecord {
            session_id: Some(if record == "foreign" { "other" } else { "s" }.into()),
            at: Some(42),
            items: self.history(record, id).into_iter().map(|row| row.map_detail(|_| ())).collect(),
        }
    }
}

#[test]
fn ordinary_history_shares_metadata_without_reparsing_and_keeps_scope_and_time() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.jsonl");
    std::fs::write(&path, "first\nforeign\nlast\n").unwrap();
    let parses = Arc::new(AtomicUsize::new(0));
    let projections = Arc::new(AtomicUsize::new(0));
    let parser = Combined { parses: parses.clone(), projections: projections.clone() };
    let (writer, adapters) = large::indexed(dir.path(), &path, parser);
    parses.store(0, Ordering::Relaxed);
    let cache = super::super::HistoryCache::default();
    let view = cache.read_scoped(&adapters, writer.reader(), "test", "s", None).unwrap();
    assert_eq!(parses.load(Ordering::Relaxed), 0, "history metadata must not trigger a separate parse");
    assert_eq!(projections.load(Ordering::Relaxed), 3);
    assert_eq!(view.entries.iter().map(|entry| entry.text.as_str()).collect::<Vec<_>>(), ["first", "last"]);
    assert!(view.entries.iter().all(|entry| entry.at == Some(42)));
    assert_eq!(
        serde_json::to_value(&view).unwrap(),
        serde_json::to_value(cache.read_scoped(&adapters, writer.reader(), "test", "s", None).unwrap())
            .unwrap()
    );
    assert_eq!(projections.load(Ordering::Relaxed), 3, "a cache hit reuses the combined projection");
    std::fs::remove_file(&path).unwrap();
    let archived = read(&adapters, writer.reader(), "test", "s").unwrap();
    assert_eq!(archived.entries[0].text, "archived");
    assert_eq!(parses.load(Ordering::Relaxed), 0, "archive fallback must keep combined metadata projection");
    assert_eq!(projections.load(Ordering::Relaxed), 4);
    drop(writer);
    dir.close().unwrap();
}

#[test]
fn default_combined_projection_filters_foreign_records_before_rich_history() {
    struct Legacy;
    impl SourceParser for Legacy {
        fn parse_version(&self) -> u32 {
            1
        }
        fn parse(&self, record: &str) -> ParsedRecord {
            ParsedRecord {
                session_id: Some(if record == "foreign" { "other" } else { "s" }.into()),
                cwd: Some("/work".into()),
                ..Default::default()
            }
        }
        fn history(&self, record: &str, id: &str) -> Vec<HistoryItem> {
            assert_ne!(record, "foreign", "unrelated records must be rejected before rich projection");
            vec![catch_source::history::item(id, ChatKind::User, record.into())]
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.jsonl");
    std::fs::write(&path, "first\nforeign\nlast\n").unwrap();
    let (writer, adapters) = large::indexed(dir.path(), &path, Legacy);
    let view = read(&adapters, writer.reader(), "test", "s").unwrap();
    assert_eq!(view.entries.iter().map(|entry| entry.text.as_str()).collect::<Vec<_>>(), ["first", "last"]);
    drop(writer);
    dir.close().unwrap();
}
