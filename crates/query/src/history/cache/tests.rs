use super::*;
use catch_domain::{AgentId, ChatKind, Cursor, HistoryItem, ParsedRecord};
use catch_source::{DiscoveredFile, Discovery, RecordStream, SourceAdapter, SourceParser, SourceReader};
use catch_store::SessionFile;
use std::io;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

struct ReaderStub;
impl SourceReader for ReaderStub {
    fn discover(&self) -> Discovery {
        Discovery::default()
    }
    fn open(&self, _: &DiscoveredFile, _: Option<&Cursor>) -> io::Result<Option<Box<dyn RecordStream + '_>>> {
        Ok(None)
    }
    fn strip_version(&self) -> u32 {
        1
    }
    fn watch_roots(&self) -> Vec<PathBuf> {
        Vec::new()
    }
}
struct Parser(Arc<AtomicUsize>);
impl SourceParser for Parser {
    fn parse_version(&self) -> u32 {
        1
    }
    fn parse(&self, _: &str) -> ParsedRecord {
        ParsedRecord::default()
    }
    fn history(&self, record: &str, id: &str) -> Vec<HistoryItem> {
        self.0.fetch_add(1, Ordering::Relaxed);
        vec![catch_source::history::item(id, ChatKind::User, record.into())]
    }
}

fn load(cache: &HistoryCache, path: &Path, id: i64, version: i64, session: &str, count: &Arc<AtomicUsize>) {
    let adapter = SourceAdapter {
        id: AgentId("test".into()),
        name: "test".into(),
        reader: Box::new(ReaderStub),
        parser: Box::new(Parser(count.clone())),
        resume: None,
        setup: crate::history::tests::SETUP,
    };
    let file = SessionFile { id, version, path: path.to_string_lossy().into() };
    let projection = Projection { adapter: &adapter, file: &file, session_id: session, branch: None };
    assert!(cache.original(&projection).is_ok());
}

#[test]
fn lru_evicts_to_the_total_budget_and_scope_and_version_do_not_alias() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.jsonl");
    std::fs::write(&path, "record\n").unwrap();
    let mut cache = HistoryCache::default();
    let count = Arc::new(AtomicUsize::new(0));
    load(&cache, &path, 1, 1, "s", &count);
    // Temporary path lengths differ across platforms; admit exactly two equal-sized scopes.
    cache.budget = cache.registry.lock().unwrap().bytes * 2;
    load(&cache, &path, 2, 1, "s", &count);
    load(&cache, &path, 1, 1, "s", &count);
    assert_eq!(count.load(Ordering::Relaxed), 2);
    load(&cache, &path, 3, 1, "s", &count);
    load(&cache, &path, 1, 1, "s", &count);
    assert_eq!(count.load(Ordering::Relaxed), 3, "most recently used entry survives");
    load(&cache, &path, 2, 1, "s", &count);
    assert_eq!(count.load(Ordering::Relaxed), 4, "least recently used entry was evicted");
    load(&cache, &path, 2, 2, "s", &count);
    load(&cache, &path, 2, 2, "other", &count);
    assert_eq!(count.load(Ordering::Relaxed), 6);
    let registry = cache.registry.lock().unwrap();
    assert!(registry.bytes <= cache.budget);
    assert!(registry.values.len() <= 2);
    drop(registry);
    dir.close().unwrap();
}

#[test]
fn concurrent_readers_share_one_parse_and_active_file_locks_survive_eviction() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.jsonl");
    std::fs::write(&path, "record\n".repeat(200)).unwrap();
    let cache = HistoryCache::default();
    let count = Arc::new(AtomicUsize::new(0));
    let barrier = std::sync::Barrier::new(8);
    std::thread::scope(|scope| {
        for _ in 0..8 {
            scope.spawn(|| {
                barrier.wait();
                load(&cache, &path, 1, 1, "s", &count);
            });
        }
    });
    assert_eq!(count.load(Ordering::Relaxed), 200);
    let first = cache.file_lock(&("test".into(), 1));
    let _guard = first.lock().unwrap();
    let same = cache.file_lock(&("test".into(), 1));
    let other = cache.file_lock(&("test".into(), 2));
    assert!(Arc::ptr_eq(&first, &same));
    assert!(same.try_lock().is_err());
    assert!(other.try_lock().is_ok(), "another file never waits for this file's lock");
    dir.close().unwrap();
}
