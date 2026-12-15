//! After a new parser version the archive is parsed again, which on a long history takes long: the
//! files a sync finds are read and shown first, and the history follows, the most recent
//! conversations first, with its progress.

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, UNIX_EPOCH};

use catch_domain::{Cursor, FileRole, Fingerprint, ParsedRecord};
use catch_source::{DiscoveredFile, Discovery, ReadBatch, RecordStream, SourceParser, SourceReader};
use catch_store::{FileKey, Writer};

use super::*;
use crate::test_support::{Files, Prompts, adapter, host};

/// What `Prompts` reads, under a new parser version that moves the working directory `/one`.
struct Corrected;

impl SourceParser for Corrected {
    fn parse_version(&self) -> u32 {
        2
    }

    fn parse(&self, record: &str) -> ParsedRecord {
        let parsed = Prompts.parse(record);
        let cwd = parsed.cwd.map(|cwd| if cwd == "/one" { "/corrected".to_owned() } else { cwd });
        ParsedRecord { cwd, ..parsed }
    }
}

/// A new parser version that fails on every record, so parsing again isolates each file.
struct Broken;

impl SourceParser for Broken {
    fn parse_version(&self) -> u32 {
        2
    }

    fn parse(&self, _record: &str) -> ParsedRecord {
        panic!("a record this version cannot read")
    }
}

/// `Corrected`, counting the records it parses in the working directory `/three`.
struct Counted(Arc<AtomicUsize>);

impl SourceParser for Counted {
    fn parse_version(&self) -> u32 {
        2
    }

    fn parse(&self, record: &str) -> ParsedRecord {
        if record.ends_with(" /three") {
            self.0.fetch_add(1, Ordering::Relaxed);
        }
        Corrected.parse(record)
    }
}

/// The sessions another process, such as the app's UI, reads in `data`, and the files still to be
/// parsed again.
fn shown_and_waiting(data: &std::path::Path) -> (Vec<String>, Vec<String>) {
    let reader = Reader::open(data).unwrap();
    let page = reader.sessions(None, None, false, 10).unwrap();
    let mut shown: Vec<String> = page.sessions.into_iter().map(|s| s.session_id).collect();
    shown.sort();
    let waiting = reader.pending_index_work().unwrap();
    let waiting = waiting.into_iter().filter(|work| work.reparse).map(|work| work.path).collect();
    (shown, waiting)
}

#[test]
fn new_files_show_before_the_archive_is_parsed_again_and_recent_conversations_go_first() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let old = Files(vec![("a", 100), ("b", 200), ("c", 300)], None);
    let mut engine =
        Engine::new(Writer::open(data.path()).unwrap(), vec![adapter(old, Prompts)], host(home.path()));
    engine.sync().unwrap();

    let files = Files(vec![("a", 100), ("b", 200), ("c", 300), ("d", 400)], None);
    engine.set_adapters(vec![adapter(files, Corrected)].into());
    let mut seen = Vec::new();
    let reindexed = std::cell::Cell::new(0);
    let edits_after_one = || if reindexed.get() == 1 { Waiting::Edits } else { Waiting::Nothing };
    let mut on_batch = |progress| {
        if let SyncProgress::Reindexing { done, .. } = progress {
            reindexed.set(done);
        }
        seen.push((progress, shown_and_waiting(data.path())));
    };
    let first = engine.sync_until(&mut on_batch, edits_after_one).unwrap();
    assert_eq!(first, SyncPass::Interrupted { changed: true });
    let names = |names: &[&str]| names.iter().map(|name| (*name).to_owned()).collect::<Vec<_>>();
    let paths = |names: &[&str]| names.iter().map(|name| format!("/{name}.jsonl")).collect::<Vec<_>>();
    assert_eq!(
        seen,
        [
            (
                SyncProgress::Reading { done: 1, total: 4 },
                (names(&["a", "b", "c", "d"]), paths(&["c", "b", "a"]))
            ),
            (
                SyncProgress::Reindexing { done: 0, total: 3 },
                (names(&["a", "b", "c", "d"]), paths(&["c", "b", "a"]))
            ),
            (
                SyncProgress::Reindexing { done: 1, total: 3 },
                (names(&["a", "b", "c", "d"]), paths(&["b", "a"]))
            ),
        ],
        "the new file shows before any is parsed again, and the most recent is parsed again first"
    );

    let mut resumed = Vec::new();
    let SyncPass::Finished(_) =
        engine.sync_until(|progress| resumed.push(progress), || Waiting::Nothing).unwrap()
    else {
        panic!("nothing waits, so the pass ends");
    };
    let progress = |done| SyncProgress::Reindexing { done, total: 3 };
    assert_eq!(resumed, [progress(1), progress(2)], "the progress goes on from where it was");
    assert!(engine.reader().pending_index_work().unwrap().is_empty());
}

/// Files of one conversation `s`, each a full batch of records at the file's time in its working
/// directory.
struct Conversation(Vec<(&'static str, u64, &'static str)>);

impl SourceReader for Conversation {
    fn discover(&self) -> Discovery {
        let files = self.0.iter().map(|(name, secs, _)| DiscoveredFile {
            size: None,
            path: PathBuf::from(format!("/{name}.jsonl")),
            role: FileRole::Main,
            modified: Some(UNIX_EPOCH + Duration::from_secs(*secs)),
            archived: false,
        });
        Discovery { files: files.collect(), failures: Vec::new() }
    }

    fn open(
        &self,
        file: &DiscoveredFile,
        cursor: Option<&Cursor>,
    ) -> std::io::Result<Option<Box<dyn RecordStream + '_>>> {
        if cursor.is_some() {
            return Ok(None);
        }
        let (_, secs, cwd) =
            self.0.iter().find(|(name, ..)| file.path.ends_with(format!("{name}.jsonl"))).unwrap();
        let fingerprint = Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 };
        Ok(Some(
            ReadBatch {
                records: vec![format!("s {secs} {cwd}"); crate::BATCH_RECORDS],
                cursor: Cursor { offset: 1, fingerprint, size: 1, modified: 0, compressed: false },
                rewritten: false,
            }
            .into_stream(),
        ))
    }

    fn strip_version(&self) -> u32 {
        1
    }

    fn watch_roots(&self) -> Vec<PathBuf> {
        Vec::new()
    }
}

#[test]
fn a_new_file_of_a_conversation_waits_for_its_earlier_files_to_be_parsed_again() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let first = Conversation(vec![("s-1", 100, "/one")]);
    let mut engine =
        Engine::new(Writer::open(data.path()).unwrap(), vec![adapter(first, Prompts)], host(home.path()));
    engine.sync().unwrap();
    let cwd = |engine: &Engine| engine.reader().session("claude-code", "s").unwrap().unwrap().cwd;
    assert_eq!(cwd(&engine).as_deref(), Some("/one"));

    let both = Conversation(vec![("s-1", 100, "/one"), ("s-2", 400, "/two")]);
    engine.set_adapters(vec![adapter(both, Corrected)].into());
    engine.sync().unwrap();
    // The first file of the conversation, parsed again, sets its working directory afresh, as
    // when no file was added; the file added later does not keep the earlier parse's.
    assert_eq!(cwd(&engine).as_deref(), Some("/corrected"));
    let key = FileKey { agent: "claude-code", path: "/s-2.jsonl" };
    assert!(engine.reader().file(key).unwrap().is_some());
    assert!(engine.reader().pending_index_work().unwrap().is_empty());
}

#[test]
fn parsing_again_no_more_than_a_batch_shows_no_progress() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let one = || Files(vec![("a", 100)], None);
    let mut engine =
        Engine::new(Writer::open(data.path()).unwrap(), vec![adapter(one(), Prompts)], host(home.path()));
    engine.sync().unwrap();

    // As when a receipt of Catch's own chat makes one file be parsed again: it ends soon, and a
    // progress shown for it would only flash.
    engine.set_adapters(vec![adapter(one(), Corrected)].into());
    let mut reports = Vec::new();
    engine.sync_with(|progress| reports.push(progress)).unwrap();
    assert_eq!(reports, []);
    assert!(engine.reader().pending_index_work().unwrap().is_empty());
}

#[test]
fn files_isolated_from_parsing_again_count_in_no_later_progress() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let files = || Files(vec![("a", 100), ("b", 200)], None);
    let mut engine =
        Engine::new(Writer::open(data.path()).unwrap(), vec![adapter(files(), Prompts)], host(home.path()));
    engine.sync().unwrap();

    engine.set_adapters(vec![adapter(files(), Broken)].into());
    let mut first = Vec::new();
    assert_eq!(engine.sync_with(|progress| first.push(progress)).unwrap().failures.len(), 2);
    assert_eq!(first, [SyncProgress::Reindexing { done: 0, total: 2 }]);

    // Both files wait under version -1 until the parser changes or the user retries, and every
    // sync skips them: they are reported, not parsed again or shown as progress.
    let mut later = Vec::new();
    let report = engine.sync_with(|progress| later.push(progress)).unwrap();
    assert_eq!(report.failures.len(), 2, "the isolated files are still reported");
    assert_eq!(later, [], "nothing is parsed again, so no progress shows");
}

#[test]
fn a_file_waiting_for_its_conversation_is_parsed_once_before_it_is_indexed() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let first = Conversation(vec![("s-1", 100, "/one")]);
    let mut engine =
        Engine::new(Writer::open(data.path()).unwrap(), vec![adapter(first, Prompts)], host(home.path()));
    engine.sync().unwrap();

    // Each new file is a batch, so the index catches up after each and after all are read.
    let files = Conversation(vec![("s-1", 100, "/one"), ("s-2", 400, "/two"), ("s-3", 500, "/three")]);
    let parsed = Arc::new(AtomicUsize::new(0));
    engine.set_adapters(vec![adapter(files, Counted(Arc::clone(&parsed)))].into());
    engine.sync().unwrap();
    assert!(engine.reader().pending_index_work().unwrap().is_empty());
    // Its first record as it is read; then all once to find that its conversation waits, and
    // twice to index them, as for every file.
    assert_eq!(parsed.load(Ordering::Relaxed), 1 + 3 * crate::BATCH_RECORDS);
}
