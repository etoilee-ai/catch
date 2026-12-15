//! The real Codex discovery observes physical compressed sizes without an extra engine stat.

use std::fs::{self, File, FileTimes};
use std::path::Path;
use std::sync::{
    Arc,
    atomic::{AtomicBool, AtomicUsize, Ordering},
};

use catch_domain::{HostEnv, ParsedRecord};
use catch_engine::Engine;
use catch_source::{SourceAdapter, SourceParser};
use catch_store::{FileKey, QuarantineStage, Writer};

struct FallibleParser {
    parser: Box<dyn SourceParser>,
    broken: Arc<AtomicBool>,
    attempts: Arc<AtomicUsize>,
}

impl SourceParser for FallibleParser {
    fn parse_version(&self) -> u32 {
        1
    }

    fn parse(&self, record: &str) -> ParsedRecord {
        self.attempts.fetch_add(1, Ordering::SeqCst);
        assert!(!self.broken.load(Ordering::SeqCst), "injected parser failure");
        self.parser.parse(record)
    }
}

fn engine(home: &Path, data: &Path, broken: &Arc<AtomicBool>, attempts: &Arc<AtomicUsize>) -> Engine {
    let host = HostEnv { home: home.to_owned(), vars: Default::default() };
    let mut sources = catch_registry::adapters(&host);
    let index = sources.iter().position(|source| source.id.as_str() == "codex").expect("Codex is registered");
    let source = sources.remove(index);
    sources.push(SourceAdapter {
        parser: Box::new(FallibleParser {
            parser: source.parser,
            broken: Arc::clone(broken),
            attempts: Arc::clone(attempts),
        }),
        ..source
    });
    Engine::new(Writer::open(data).expect("the test profile opens"), sources, host)
}

#[test]
fn compressed_source_growth_retries_even_when_its_modification_time_is_identical() {
    let home = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let day = "sessions/2026/11/20";
    let name = "rollout-2026-11-20T08-28-47-01a1f812-8d57-7393-87df-7cfc4fefbfb3.jsonl";
    let fixture =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/codex/0.170.0").join(day).join(name);
    let logical = home.path().join(".codex").join(day).join(name);
    let physical = logical.with_extension("jsonl.zst");
    fs::create_dir_all(physical.parent().unwrap()).unwrap();
    let mut content = fs::read(fixture).unwrap();
    fs::write(&physical, zstd::stream::encode_all(content.as_slice(), 0).unwrap()).unwrap();
    let metadata = fs::metadata(&physical).unwrap();
    let modified = metadata.modified().unwrap();
    let size = metadata.len();
    assert!(!logical.exists());

    let broken = Arc::new(AtomicBool::new(true));
    let attempts = Arc::new(AtomicUsize::new(0));
    let mut importer = engine(home.path(), data.path(), &broken, &attempts);
    let report = importer.sync().unwrap();
    assert_eq!(report.failures.len(), 1);
    assert!(report.failures[0].isolated());
    assert_eq!(report.failures[0].path, physical);
    drop(importer);
    let mut importer = engine(home.path(), data.path(), &broken, &attempts);
    importer.sync().unwrap();
    assert_eq!(attempts.load(Ordering::SeqCst), 1, "an unchanged source stays isolated after restart");

    content.extend_from_slice(
        b"\n{\"type\":\"quarantine_size_regression\",\"value\":\"abcdefghijklmnopqrstuvwxyz0123456789\"}\n",
    );
    fs::write(&physical, zstd::stream::encode_all(content.as_slice(), 0).unwrap()).unwrap();
    File::options()
        .write(true)
        .open(&physical)
        .unwrap()
        .set_times(FileTimes::new().set_modified(modified))
        .unwrap();
    assert_eq!(fs::metadata(&physical).unwrap().modified().unwrap(), modified);
    assert!(fs::metadata(&physical).unwrap().len() > size);
    broken.store(false, Ordering::SeqCst);
    assert!(importer.sync().unwrap().failures.is_empty(), "growth must retry without an explicit request");
    assert!(attempts.load(Ordering::SeqCst) > 1);
    assert!(importer.reader().session("codex", "01a1f812-8d57-7393-87df-7cfc4fefbfb3").unwrap().is_some());
    assert!(
        importer
            .reader()
            .file_quarantine(
                FileKey { agent: "codex", path: &logical.to_string_lossy() },
                QuarantineStage::Source,
            )
            .unwrap()
            .is_none()
    );
}
