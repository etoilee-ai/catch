//! The changes a file's writes made, read from the agents' session files. The archive
//! keeps no file contents (ADR-0001 §4), so a change can be shown only while the agent keeps the
//! record of it, and only as that record has it.

use std::cmp::Reverse;
use std::collections::HashMap;
use std::io::{self, Read};
use std::path::Path;

use catch_domain::{
    AgentId, Event, FileHistory, MonthWrites, RecordedChange, SystemText, WriteRecord, WriteSources,
};
use catch_source::{SourceAdapter, open_jsonl_snapshot};

use crate::history::lines::Lines;

/// Reads the change of every write in `history` into its `recorded`, reading each session file
/// once and only as far as its last write there.
pub fn read_changes(adapters: &[SourceAdapter], history: &mut FileHistory) {
    let files = std::iter::once(&history.file).chain(&history.other_worktrees);
    let records = files
        .flat_map(|file| &file.conversations)
        .flat_map(|c| c.writes.iter().map(|write| (&c.agent, &write.record)));
    let changes = changes_for(adapters, records, |change| change);
    let files = std::iter::once(&mut history.file).chain(&mut history.other_worktrees);
    for conversation in files.flat_map(|file| &mut file.conversations) {
        for write in &mut conversation.writes {
            write.recorded = changes.get(&(conversation.agent.clone(), write.record.clone())).cloned();
        }
    }
}

/// Read only the requested records, once per session. Project each change before retaining it
/// so callers showing excerpts need not accumulate every complete patch.
pub fn changes_for<'a, T>(
    adapters: &[SourceAdapter],
    records: impl Iterator<Item = (&'a AgentId, &'a WriteRecord)>,
    project: impl Fn(RecordedChange) -> T,
) -> HashMap<(AgentId, WriteRecord), T> {
    let mut wanted: HashMap<(&AgentId, &str), Vec<&WriteRecord>> = HashMap::new();
    for (agent, record) in records {
        wanted.entry((agent, &record.source)).or_default().push(record);
    }
    let mut changes = HashMap::new();
    for ((agent, source), records) in wanted {
        // Every agent the archive holds has an adapter.
        let Some(adapter) = adapters.iter().find(|adapter| adapter.id == *agent) else { continue };
        let read = open_source(adapter, source).and_then(|reader| {
            records_in(reader, &records, |record, text| {
                let change = recorded(adapter, text, record);
                changes.insert((agent.clone(), record.clone()), project(change));
            })
            .map_err(|error| unavailable(&error))
        });
        for record in records {
            let key = (agent.clone(), record.clone());
            if let Err(why) = &read {
                // As before, a read error invalidates the entire session snapshot.
                changes.insert(key, project(why.clone()));
            } else {
                // Missing or oversized records no longer match the indexed write.
                changes.entry(key).or_insert_with(|| project(RecordedChange::SourceChanged));
            }
        }
    }
    changes
}

/// Visit every requested path on a line before reading the next one. Keeping even a few
/// dozen raw JSONL records alive together can cost several GiB.
fn records_in(
    reader: impl Read,
    records: &[&WriteRecord],
    mut visit: impl FnMut(&WriteRecord, &str),
) -> io::Result<()> {
    let mut requested: HashMap<i64, Vec<&WriteRecord>> = HashMap::new();
    for &record in records {
        requested.entry(record.seq).or_default().push(record);
    }
    let mut lines = Lines::new(reader);
    while !requested.is_empty() {
        let Some(line) = lines.next()? else { break };
        let seq = i64::try_from(line.sequence).unwrap_or(i64::MAX);
        if let (Some(writes), Some(text)) = (requested.remove(&seq), line.text) {
            for write in writes {
                visit(write, &text);
            }
        }
    }
    Ok(())
}

/// How many writes of each agent in each month are in session files that are gone or cannot be
/// opened now, opening each file once as `read_changes` does: the latest month first under each
/// agent, writes without a time last. Files are only opened, not read through: one that changed
/// since the archive read it is found by `read_changes`, which reads the writes' records.
pub fn writes_by_month(adapters: &[SourceAdapter], sources: &WriteSources) -> Vec<MonthWrites> {
    let mut opened: HashMap<(&AgentId, &str), Option<RecordedChange>> = HashMap::new();
    let mut months: HashMap<(&AgentId, Option<&str>), MonthWrites> = HashMap::new();
    for source in &sources.sources {
        // Every agent the archive holds has an adapter.
        let Some(adapter) = adapters.iter().find(|adapter| adapter.id == source.agent) else { continue };
        let why = opened
            .entry((&source.agent, &source.source))
            .or_insert_with(|| open_source(adapter, &source.source).err());
        let month = months.entry((&source.agent, source.month.as_deref())).or_insert_with(|| MonthWrites {
            agent: source.agent.clone(),
            month: source.month.clone(),
            writes: 0,
            gone: 0,
            unopened: 0,
        });
        month.writes = month.writes.saturating_add(source.writes);
        match why {
            None => {}
            Some(RecordedChange::SourceMissing) => month.gone = month.gone.saturating_add(source.writes),
            Some(_) => month.unopened = month.unopened.saturating_add(source.writes),
        }
    }
    let mut months: Vec<MonthWrites> = months.into_values().collect();
    months.sort_by(|a, b| a.agent.cmp(&b.agent).then_with(|| Reverse(&a.month).cmp(&Reverse(&b.month))));
    months
}

/// The session file the archive knows as `source`, where its agent keeps it now.
fn open_source(adapter: &SourceAdapter, source: &str) -> Result<Box<dyn Read>, RecordedChange> {
    let opened = adapter.reader.source_path(Path::new(source)).and_then(|path| open_jsonl_snapshot(&path));
    opened.map_err(|error| unavailable(&error))
}

fn unavailable(error: &io::Error) -> RecordedChange {
    match error.kind() {
        io::ErrorKind::NotFound => RecordedChange::SourceMissing,
        _ => RecordedChange::SourceUnreadable(SystemText::of(error)),
    }
}

/// The change `record` holds, when it still reports the write the archive found in it.
fn recorded(adapter: &SourceAdapter, text: &str, record: &WriteRecord) -> RecordedChange {
    let reports = adapter
        .parser
        .parse(text)
        .events
        .iter()
        .any(|event| matches!(event, Event::FileWritten { path, .. } if *path == record.path));
    if !reports {
        return RecordedChange::SourceChanged;
    }
    adapter
        .parser
        .file_patches(text)
        .into_iter()
        .find(|(path, _)| *path == record.path)
        .map_or(RecordedChange::NotRecorded, |(_, hunks)| RecordedChange::Patch(hunks))
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use catch_domain::{
        Cursor, FileChange, FileConversation, FileWrite, FileWrites, ParsedRecord, PatchHunk, SourceWrites,
    };
    use catch_source::{DiscoveredFile, Discovery, RecordStream, SourceParser, SourceReader};
    use serde_json::Value;

    use super::*;

    /// An agent whose records `{"wrote": path, "lines": [...]}` report writing `path`, with the
    /// lines of a change when they are there.
    struct Parser;
    impl SourceParser for Parser {
        fn parse_version(&self) -> u32 {
            1
        }
        fn parse(&self, record: &str) -> ParsedRecord {
            let value: Value = serde_json::from_str(record).unwrap();
            let events = value["wrote"].as_str().map(|path| Event::FileWritten {
                path: path.into(),
                action: catch_domain::WriteAction::Modified,
            });
            ParsedRecord { events: events.into_iter().collect(), ..Default::default() }
        }
        fn file_patches(&self, record: &str) -> Vec<(String, Vec<PatchHunk>)> {
            let value: Value = serde_json::from_str(record).unwrap();
            let Some(lines) = value["lines"].as_array() else { return Vec::new() };
            let lines = lines.iter().filter_map(Value::as_str);
            let hunk = catch_source::patch::hunk((1, 1), (1, 1), lines).unwrap();
            vec![(value["wrote"].as_str().unwrap().to_owned(), vec![hunk])]
        }
    }

    /// Counts how many times a session file is opened, and may not open `denied.jsonl`.
    struct Reader(Arc<AtomicUsize>);
    impl SourceReader for Reader {
        fn discover(&self) -> Discovery {
            Discovery::default()
        }
        fn open(
            &self,
            _: &DiscoveredFile,
            _: Option<&Cursor>,
        ) -> io::Result<Option<Box<dyn RecordStream + '_>>> {
            Ok(None)
        }
        fn strip_version(&self) -> u32 {
            1
        }
        fn watch_roots(&self) -> Vec<std::path::PathBuf> {
            Vec::new()
        }
        fn source_path(&self, path: &Path) -> io::Result<std::path::PathBuf> {
            self.0.fetch_add(1, Ordering::Relaxed);
            if path.ends_with("denied.jsonl") {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
            Ok(path.to_path_buf())
        }
    }

    fn adapter(opened: Arc<AtomicUsize>) -> SourceAdapter {
        SourceAdapter {
            id: AgentId("test".into()),
            name: "Test".into(),
            reader: Box::new(Reader(opened)),
            parser: Box::new(Parser),
            resume: None,
            setup: crate::history::tests::SETUP,
        }
    }

    fn write(source: &Path, seq: i64) -> FileWrite {
        let source = source.to_str().unwrap().to_owned();
        FileWrite {
            at: None,
            change: FileChange::Modified,
            record: WriteRecord { source, seq, path: "/w/a.rs".into() },
            recorded: None,
            ranges: None,
            prompt: None,
            earlier_path: None,
        }
    }

    #[test]
    fn projects_all_paths_on_a_record_before_reading_the_next() {
        use std::cell::Cell;

        struct Second<'a>(&'a Cell<usize>);
        impl Read for Second<'_> {
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                assert_eq!(self.0.get(), 2, "finish both paths before reading the second record");
                b"second\n".as_slice().read(buf)
            }
        }

        let count = Cell::new(0);
        let reader = b"first\n".as_slice().chain(Second(&count));
        let first = write(Path::new("session"), 0).record;
        let other = WriteRecord { path: "/w/b.rs".into(), ..first.clone() };
        let second = write(Path::new("session"), 1).record;
        let mut seen = Vec::new();
        records_in(reader, &[&second, &first, &other], |record, text| {
            seen.push((record.path.clone(), text.to_owned()));
            count.set(seen.len());
        })
        .unwrap();
        assert_eq!(
            seen,
            [("/w/a.rs", "first"), ("/w/b.rs", "first"), ("/w/a.rs", "second")]
                .map(|(path, text)| (path.to_owned(), text.to_owned()))
        );
    }

    #[test]
    fn each_write_shows_the_change_its_record_holds_or_why_it_cannot() {
        let dir = tempfile::tempdir().unwrap();
        let session = dir.path().join("session.jsonl");
        let records = [
            r#"{"wrote":"/w/a.rs","lines":["-old","+new"]}"#,
            "",
            r#"{"wrote":"/w/a.rs"}"#,
            r#"{"said":"hi"}"#,
        ];
        std::fs::write(&session, records.join("\n") + "\n").unwrap();
        let writes = [
            write(&session, 0),
            write(&session, 1),
            write(&session, 2),
            write(&session, 9),
            write(&dir.path().join("deleted.jsonl"), 0),
            write(dir.path(), 0),
        ];
        let conversation = |writes: &[FileWrite]| FileConversation {
            agent: AgentId("test".into()),
            session_id: "s".into(),
            project_id: String::new(),
            title: None,
            writes: writes.to_vec(),
        };
        let mut history = FileHistory {
            file: FileWrites {
                path: "/w/a.rs".into(),
                conversations: vec![conversation(&writes[..4])],
                left_out: 0,
            },
            other_worktrees: vec![FileWrites {
                path: "/v/a.rs".into(),
                conversations: vec![conversation(&writes[4..])],
                left_out: 0,
            }],
            other_worktrees_left_out: 0,
        };
        let opened = Arc::new(AtomicUsize::new(0));
        read_changes(&[adapter(opened.clone())], &mut history);

        let recorded = |file: &FileWrites| -> Vec<RecordedChange> {
            file.conversations[0].writes.iter().map(|write| write.recorded.clone().unwrap()).collect()
        };
        let patch = PatchHunk {
            old_start: 1,
            old_lines: 1,
            new_start: 1,
            new_lines: 1,
            lines: vec!["-old".into(), "+new".into()],
        };
        // Blank lines are not records, as the archive counts them.
        assert_eq!(
            recorded(&history.file),
            [
                RecordedChange::Patch(vec![patch]),
                RecordedChange::NotRecorded,
                RecordedChange::SourceChanged,
                RecordedChange::SourceChanged,
            ]
        );
        let elsewhere = recorded(&history.other_worktrees[0]);
        assert_eq!(elsewhere[0], RecordedChange::SourceMissing);
        assert!(matches!(elsewhere[1], RecordedChange::SourceUnreadable(_)), "{elsewhere:?}");
        assert_eq!(opened.load(Ordering::Relaxed), 3, "each session file is read once");
    }

    #[test]
    fn writes_count_by_month_as_gone_or_unopened_when_their_session_file_is() {
        let dir = tempfile::tempdir().unwrap();
        let kept = dir.path().join("kept.jsonl");
        std::fs::write(&kept, "").unwrap();
        let path = |name: &str| dir.path().join(name).to_str().unwrap().to_owned();
        let source = |name: &str, month: Option<&str>, writes| SourceWrites {
            agent: AgentId("test".into()),
            source: path(name),
            month: month.map(str::to_owned),
            writes,
        };
        let sources = WriteSources {
            sources: vec![
                source("deleted.jsonl", None, 1),
                source("kept.jsonl", Some("2026-11"), 1),
                source("deleted.jsonl", Some("2026-11"), 2),
                source("kept.jsonl", Some("2026-12"), 3),
                source("denied.jsonl", Some("2026-11"), 4),
            ],
            left_out: 0,
        };
        let opened = Arc::new(AtomicUsize::new(0));
        let months = writes_by_month(&[adapter(opened.clone())], &sources);
        let counted: Vec<_> =
            months.iter().map(|m| (m.month.as_deref(), m.writes, m.gone, m.unopened)).collect();
        assert_eq!(counted, [(Some("2026-12"), 3, 0, 0), (Some("2026-11"), 7, 2, 4), (None, 1, 1, 0)]);
        assert_eq!(opened.load(Ordering::Relaxed), 3, "each session file is opened once");
    }
}
