use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use catch_domain::{AgentId, Cursor, Event, FileRole, Fingerprint, ParsedRecord};
use catch_source::{
    DiscoveredFile, Discovery, ReadBatch, RecordStream, SourceAdapter, SourceParser, SourceReader,
};
use catch_store::{FileKey, Writer};

use super::LOOKAHEAD_BYTES;
use crate::Engine;

const KEY: FileKey<'static> = FileKey { agent: "claude-code", path: "/a.jsonl" };

/// One file whose records are `session cwd` (`-` for neither) and padding. Each read takes the
/// next of `contents`, the last one repeating, so a test can change the file between two reads.
struct File {
    contents: Vec<Vec<String>>,
    opens: Arc<Mutex<usize>>,
}

impl SourceReader for File {
    fn discover(&self) -> Discovery {
        let file = DiscoveredFile {
            size: None,
            path: PathBuf::from(KEY.path),
            role: FileRole::Main,
            modified: None,
            archived: false,
        };
        Discovery { files: vec![file], failures: Vec::new() }
    }

    fn open(
        &self,
        _: &DiscoveredFile,
        cursor: Option<&Cursor>,
    ) -> io::Result<Option<Box<dyn RecordStream + '_>>> {
        if cursor.is_some() {
            return Ok(None);
        }
        let mut opens = self.opens.lock().unwrap();
        let records = self.contents[(*opens).min(self.contents.len() - 1)].clone();
        *opens += 1;
        let fingerprint = Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 };
        let cursor = Cursor { offset: 1, fingerprint, size: 1, modified: 0, compressed: false };
        Ok(Some(ReadBatch { records, cursor, rewritten: false }.into_stream()))
    }

    fn strip_version(&self) -> u32 {
        1
    }

    fn watch_roots(&self) -> Vec<PathBuf> {
        Vec::new()
    }
}

struct Facts;

impl SourceParser for Facts {
    fn parse_version(&self) -> u32 {
        1
    }

    fn parse(&self, record: &str) -> ParsedRecord {
        let mut fields = record.splitn(3, ' ');
        let known = |field: Option<&str>| field.filter(|field| *field != "-").map(str::to_owned);
        ParsedRecord {
            session_id: known(fields.next()),
            cwd: known(fields.next()),
            at: Some(1000),
            events: vec![Event::Prompt { text: "a prompt".into() }],
            ..Default::default()
        }
    }
}

/// Records that say nothing of their conversation and fill more than the lookahead, followed by
/// the record that says which conversation it is and where it ran.
fn late_facts(cwd: &Path) -> Vec<String> {
    let padding = format!("- - {}", "x".repeat(LOOKAHEAD_BYTES / 2));
    vec![padding.clone(), padding.clone(), padding, format!("late {}", cwd.display())]
}

/// An engine over the file, and how many times it was opened.
fn engine(data: &Path, home: &Path, contents: Vec<Vec<String>>) -> (Engine, Arc<Mutex<usize>>) {
    let opens = Arc::new(Mutex::new(0));
    let adapter = SourceAdapter {
        id: AgentId(KEY.agent.into()),
        name: "Claude Code".into(),
        reader: Box::new(File { contents, opens: Arc::clone(&opens) }),
        parser: Box::new(Facts),
        resume: None,
        setup: crate::test_support::SETUP,
    };
    (Engine::new(Writer::open(data).unwrap(), vec![adapter], crate::test_support::host(home)), opens)
}

#[test]
fn a_conversation_named_after_the_lookahead_is_stored_from_a_second_read() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (mut engine, opens) = engine(data.path(), home.path(), vec![late_facts(&home.path().join("work"))]);
    let report = engine.sync().unwrap();
    assert_eq!((report.files_read, report.records_added), (1, 4));
    assert_eq!(*opens.lock().unwrap(), 2, "read once to learn its conversation, once to store it");
    let file = engine.reader().file(KEY).unwrap().unwrap();
    assert_eq!(engine.reader().records(file.id, file.version, 0).unwrap().len(), 4);
    assert_eq!(engine.reader().sessions(None, None, false, 10).unwrap().total, 1);
    drop(engine);
    data.close().unwrap();
}

#[test]
fn a_conversation_named_after_the_lookahead_in_an_excluded_directory_is_never_stored() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let secret = home.path().join("secret");
    let (mut engine, opens) = engine(data.path(), home.path(), vec![late_facts(&secret.join("app"))]);
    engine.edit(|edit| edit.exclude_dir(&secret)).unwrap();
    let report = engine.sync().unwrap();
    assert_eq!((report.files_read, report.records_added), (1, 0));
    assert_eq!(*opens.lock().unwrap(), 1);
    let file = engine.reader().file(KEY).unwrap().unwrap();
    assert!(file.excluded);
    assert!(engine.reader().records(file.id, file.version, 0).unwrap().is_empty());
    assert_eq!(engine.reader().sessions(None, None, false, 10).unwrap().total, 0);
    assert_eq!(engine.sync().unwrap().files_read, 0, "its cursor moved on");
    drop(engine);
    data.close().unwrap();
}

/// The second read stores what the file holds then; if that names its conversation otherwise than
/// the first read learned, the decision to store it no longer holds, and nothing is stored.
#[test]
fn a_file_that_changes_between_its_two_reads_is_decided_again() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let secret = home.path().join("secret");
    let first = late_facts(&home.path().join("work"));
    let second = late_facts(&secret.join("app"));
    let (mut engine, opens) = engine(data.path(), home.path(), vec![first, second]);
    engine.edit(|edit| edit.exclude_dir(&secret)).unwrap();

    let report = engine.sync().unwrap();
    assert_eq!((report.files_read, report.records_added), (0, 0));
    assert_eq!(engine.reader().file(KEY).unwrap(), None);
    assert_eq!(*opens.lock().unwrap(), 2);

    let report = engine.sync().unwrap();
    assert_eq!((report.files_read, report.records_added), (1, 0));
    assert!(engine.reader().file(KEY).unwrap().unwrap().excluded);
    assert_eq!(engine.reader().sessions(None, None, false, 10).unwrap().total, 0);
    drop(engine);
    data.close().unwrap();
}
