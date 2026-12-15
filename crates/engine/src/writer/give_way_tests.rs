//! The writer's sync gives way between files to the user's changes and to closing.

use std::collections::BTreeMap;
use std::io;
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, Sender, SyncSender, channel, sync_channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use catch_domain::{Changes, Cursor, SyncState};
use catch_source::{DiscoveredFile, Discovery, RecordStream, SourceAdapter, SourceReader};
use catch_store::{FileKey, Reader};

use super::run::Loop;
use super::*;
use crate::test_support::{Files, Prompts};

/// The sessions of the files, newest first; each file is a full batch of records.
const SESSIONS: [&str; 5] = ["e", "d", "c", "b", "a"];

/// Says on `reading` which file it reads for the first time, and holds the read of `d` until
/// `go` hears from the test or is dropped.
struct Held {
    files: Files,
    reading: Mutex<Sender<&'static str>>,
    go: Mutex<Receiver<()>>,
}

impl SourceReader for Held {
    fn discover(&self) -> Discovery {
        self.files.discover()
    }

    fn open(
        &self,
        file: &DiscoveredFile,
        cursor: Option<&Cursor>,
    ) -> io::Result<Option<Box<dyn RecordStream + '_>>> {
        let stream = self.files.open(file, cursor)?;
        let session = SESSIONS.into_iter().find(|session| file.path.ends_with(format!("{session}.jsonl")));
        if let (Some(_), Some(session)) = (&stream, session) {
            let _ = self.reading.lock().unwrap().send(session);
            if session == "d" {
                let _ = self.go.lock().unwrap().recv();
            }
        }
        Ok(stream)
    }

    fn strip_version(&self) -> u32 {
        1
    }

    fn watch_roots(&self) -> Vec<PathBuf> {
        Vec::new()
    }
}

/// An app whose sources are the held files, recording each sync state it hears of.
struct App {
    adapters: Arc<[SourceAdapter]>,
    writer: Arc<BackgroundWriter>,
    states: Mutex<Vec<SyncState>>,
}

impl Shell for Arc<App> {
    fn configure(&self, _: &BTreeMap<String, String>) -> Arc<[SourceAdapter]> {
        self.adapters.clone()
    }

    fn changed(&self, changes: Changes) {
        if changes.sync {
            self.states.lock().unwrap().push(self.writer.state());
        }
    }

    fn synced(&self, _: &SyncReport) {}
}

/// A writer for a new store whose sources are the held files: what each first read says, and
/// what lets the read of `d` finish.
fn held() -> (tempfile::TempDir, Arc<App>, Wakes, Receiver<&'static str>, SyncSender<()>) {
    let data = tempfile::tempdir().unwrap();
    let (reading, read) = channel();
    let (go, held) = sync_channel(1);
    let files = Files(vec![("a", 100), ("b", 200), ("c", 300), ("d", 400), ("e", 500)], None);
    let reader = Held { files, reading: Mutex::new(reading), go: Mutex::new(held) };
    let host = crate::test_support::host(data.path());
    let (writer, wakes) = BackgroundWriter::new(data.path().into(), host, Vec::new().into());
    let app = Arc::new(App {
        adapters: vec![crate::test_support::adapter(reader, Prompts)].into(),
        writer: Arc::new(writer),
        states: Mutex::default(),
    });
    (data, app, wakes, read, go)
}

/// The sessions whose file the archive holds, newest first.
fn archived(reader: &Reader) -> Vec<&'static str> {
    let held = |session: &&str| {
        let path = format!("/{session}.jsonl");
        reader.file(FileKey { agent: "claude-code", path: &path }).unwrap().is_some()
    };
    SESSIONS.into_iter().filter(held).collect()
}

/// Stops the writer however the test ends, so the scope can join its thread.
struct StopOnDrop<'a>(&'a BackgroundWriter);

impl Drop for StopOnDrop<'_> {
    fn drop(&mut self) {
        self.0.request_shutdown();
    }
}

fn next_read(read: &Receiver<&'static str>) -> &'static str {
    read.recv_timeout(Duration::from_secs(10)).expect("a file is read")
}

#[test]
fn a_change_made_during_an_import_is_written_before_the_files_that_remain() {
    let (data, app, wakes, read, go) = held();
    std::thread::scope(|scope| {
        let (writer, shell) = (&*app.writer, &app);
        let running = scope.spawn(move || Loop { writer, shell, wakes: &wakes }.run());
        let _stop = StopOnDrop(writer);
        assert_eq!((next_read(&read), next_read(&read)), ("e", "d"));
        let written = writer.write(|edit| Ok(archived(edit.engine.reader()))).unwrap();
        go.send(()).unwrap();
        assert_eq!(written.wait().unwrap(), ["e", "d"], "the change waits only for the file being read");

        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while !matches!(writer.state(), SyncState::Synced { .. }) {
            assert!(std::time::Instant::now() < deadline, "still {:?}", writer.state());
            std::thread::sleep(Duration::from_millis(10));
        }
        let reader = Reader::open(data.path()).unwrap();
        assert_eq!(archived(&reader), SESSIONS, "the next pass read the files that remained");
        assert_eq!(reader.sessions(None, None, false, 10).unwrap().total, 5);
        drop(_stop);
        assert_eq!(running.join().unwrap(), None);
    });
    let states = app.states.lock().unwrap();
    let importing = |done| SyncState::Importing { done, total: 5 };
    // The import's progress goes on from where it was when the change was written.
    assert_eq!(states[..3], [importing(1), importing(3), importing(4)], "{states:?}");
    assert!(matches!(states[3], SyncState::Synced { .. }), "{states:?}");
}

#[test]
fn a_chat_turn_recorded_during_an_import_is_written_before_the_files_that_remain() {
    let (data, app, wakes, read, go) = held();
    std::thread::scope(|scope| {
        let (writer, shell) = (&*app.writer, &app);
        let running = scope.spawn(move || Loop { writer, shell, wakes: &wakes }.run());
        let _stop = StopOnDrop(writer);
        assert_eq!((next_read(&read), next_read(&read)), ("e", "d"));
        let started =
            catch_domain::ChatRunEvent::Started { agent: "codex".into(), session_id: "s".into(), at: 1 };
        writer.record_chat_run(started).unwrap();
        go.send(()).unwrap();
        assert_eq!(next_read(&read), "c");
        let runs = Reader::open(data.path()).unwrap().chat_runs().unwrap();
        assert!(runs.iter().any(|run| run.session_id == "s"), "the turn waits only for the file being read");
        drop(_stop);
        assert_eq!(running.join().unwrap(), None);
    });
}

#[test]
fn closing_during_an_import_stops_it_after_the_file_being_read() {
    let (data, app, wakes, read, go) = held();
    std::thread::scope(|scope| {
        let (writer, shell) = (&*app.writer, &app);
        let running = scope.spawn(move || Loop { writer, shell, wakes: &wakes }.run());
        let _stop = StopOnDrop(writer);
        assert_eq!((next_read(&read), next_read(&read)), ("e", "d"));
        writer.request_shutdown();
        drop(go);
        assert_eq!(running.join().unwrap(), None);
    });
    assert_eq!(read.try_iter().collect::<Vec<_>>(), Vec::<&str>::new(), "no file after it was read");
    assert_eq!(archived(&Reader::open(data.path()).unwrap()), ["e", "d"]);
    assert!(!data.path().join("backups").exists(), "a stopping writer starts no backup");
}
