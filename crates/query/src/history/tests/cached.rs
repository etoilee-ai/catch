use super::*;
use crate::history::HistoryCache;
use std::io::Write;

fn json(history: impl std::borrow::Borrow<catch_domain::ChatHistory>) -> serde_json::Value {
    serde_json::to_value(history.borrow()).unwrap()
}

fn append(path: &Path, bytes: &[u8]) {
    std::fs::OpenOptions::new().append(true).open(path).unwrap().write_all(bytes).unwrap();
}

#[test]
fn hits_do_not_parse_and_append_only_reparses_the_last_complete_record() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.jsonl");
    std::fs::write(&path, "first\nsecond\nthird\npartial").unwrap();
    let count = Arc::new(AtomicUsize::new(0));
    let (writer, adapters) = large::indexed(dir.path(), &path, Parser(count.clone()));
    let cache = HistoryCache::default();
    let load = || cache.read_scoped(&adapters, writer.reader(), "test", "s", None).unwrap();
    let first = load();
    assert_eq!(count.load(Ordering::Relaxed), 3);
    assert_eq!(json(load()), json(&first));
    assert_eq!(count.load(Ordering::Relaxed), 3);
    append(&path, b"-complete\n\nlast\n");
    let appended = load();
    assert_eq!(count.load(Ordering::Relaxed), 6, "old tail and two new records, not the prefix");
    assert_eq!(json(&appended), json(read(&adapters, writer.reader(), "test", "s").unwrap()));
    assert_eq!(appended.entries.len(), 5);
    drop(writer);
    dir.close().unwrap();
}

#[test]
fn equal_size_and_mtime_rewrites_truncation_and_source_restore_revalidate() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.jsonl");
    std::fs::write(&path, "first\nsecond\n").unwrap();
    let (writer, adapters) = large::indexed(dir.path(), &path, Parser(Arc::default()));
    let cache = HistoryCache::default();
    let load = || cache.read_scoped(&adapters, writer.reader(), "test", "s", None).unwrap();
    let first = load();
    let modified = std::fs::metadata(&path).unwrap().modified().unwrap();
    std::fs::write(&path, "FIRST\nSECOND\n").unwrap();
    std::fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_times(std::fs::FileTimes::new().set_modified(modified))
        .unwrap();
    assert_ne!(json(load()), json(&first));
    std::fs::write(&path, "tiny\n").unwrap();
    assert_eq!(json(load()), json(read(&adapters, writer.reader(), "test", "s").unwrap()));
    std::fs::remove_file(&path).unwrap();
    let fallback = load();
    assert!(!fallback.source_available);
    std::fs::write(&path, "restored\n").unwrap();
    assert!(load().source_available);
    drop(writer);
    dir.close().unwrap();
}

#[test]
fn compressed_hits_use_raw_identity_and_corruption_never_caches_an_archive() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.jsonl.zst");
    let raw = "a long output\n".repeat(1000);
    std::fs::write(&path, zstd::encode_all(raw.as_bytes(), 3).unwrap()).unwrap();
    let count = Arc::new(AtomicUsize::new(0));
    let (writer, adapters) = large::indexed(dir.path(), &path, Parser(count.clone()));
    let cache = HistoryCache::default();
    let load = || cache.read_scoped(&adapters, writer.reader(), "test", "s", None).unwrap();
    let first = load();
    assert_eq!(first.entries.len(), 1000);
    assert_eq!(json(load()), json(&first));
    assert_eq!(count.load(Ordering::Relaxed), 1000);
    append(&path, b"invalid zstd frame");
    assert!(!load().source_available);
    std::fs::write(&path, zstd::encode_all(b"restored\n".as_slice(), 3).unwrap()).unwrap();
    assert_eq!(load().entries.len(), 1);
    assert!(load().source_available);
    drop(writer);
    dir.close().unwrap();
}

#[test]
fn every_append_boundary_matches_a_full_read_with_neighbor_sensitive_projection() {
    struct Neighbors;
    impl SourceParser for Neighbors {
        fn parse_version(&self) -> u32 {
            1
        }
        fn parse(&self, _: &str) -> ParsedRecord {
            Parser(Arc::default()).parse("")
        }
        fn history_with_neighbors(
            &self,
            record: &str,
            _: &str,
            neighbors: catch_source::HistoryNeighbors<'_>,
        ) -> Vec<HistoryItem> {
            // A final provisional item disappears after its next record arrives. Its stale title,
            // paths and image ownership must not leak into the newly settled projection.
            if record == "image" && neighbors.next.is_some() {
                return vec![];
            }
            let mut item = catch_source::history::item(
                record,
                ChatKind::Notice,
                format!("{:?}/{record}/{:?}", neighbors.previous, neighbors.next),
            );
            item.entry.title = if neighbors.next.is_none() { "provisional".into() } else { String::new() };
            vec![item]
        }
    }
    let raw = b"header\n\nimage\nevent\r\nresult\nimage\nevent\n\xffbad\npartial";
    // The index only identifies the source. Each split gets fresh bytes and a fresh cache.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.jsonl");
    let (writer, adapters) = large::indexed(dir.path(), &path, Neighbors);
    for split in 0..raw.len() {
        std::fs::write(&path, &raw[..split]).unwrap();
        let cache = HistoryCache::default();
        cache.read_scoped(&adapters, writer.reader(), "test", "s", None).unwrap();
        append(&path, &raw[split..]);
        let incremental = cache.read_scoped(&adapters, writer.reader(), "test", "s", None).unwrap();
        assert_eq!(
            json(incremental),
            json(read(&adapters, writer.reader(), "test", "s").unwrap()),
            "split {split}"
        );
    }
    drop(writer);
    dir.close().unwrap();
}

#[cfg(unix)]
#[test]
fn losing_permission_never_serves_the_previously_cached_source() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.jsonl");
    std::fs::write(&path, "private original\n").unwrap();
    let (writer, adapters) = large::indexed(dir.path(), &path, Parser(Arc::default()));
    let cache = HistoryCache::default();
    let load = || cache.read_scoped(&adapters, writer.reader(), "test", "s", None).unwrap();
    assert!(load().source_available);
    let original = std::fs::metadata(&path).unwrap().permissions();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o0)).unwrap();
    let denied = load();
    std::fs::set_permissions(&path, original).unwrap();
    assert!(!denied.source_available);
    assert!(matches!(
        denied.notice,
        Some(catch_domain::HistoryNotice::Archive {
            reason: catch_domain::ArchivedHistory::SourcePermissionDenied { .. }
        })
    ));
    assert!(load().source_available);
    drop(writer);
    dir.close().unwrap();
}
