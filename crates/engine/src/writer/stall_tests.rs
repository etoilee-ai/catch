//! The timer beside the writer says when one step has run for long, once, and stops saying so when
//! the step ends.

use std::collections::BTreeMap;
use std::io;
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, Sender, SyncSender, channel, sync_channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use catch_domain::{AgentId, Changes, Cursor, FileRole, ParsedRecord, SyncStage, SyncStall, SyncState};
use catch_source::{DiscoveredFile, Discovery, RecordStream, SourceAdapter, SourceParser, SourceReader};
use tracing_subscriber::layer::{Context, SubscriberExt};

use super::run::Loop;
use super::stall::tick;
use super::*;
use crate::steps::{STALLED_AFTER, TICKS_PER_MINUTE};

/// One file, whose read waits until the test lets it go, as a read from a drive that stopped
/// answering does; it says on `reading` when a read begins.
struct Hung {
    reading: Mutex<Sender<()>>,
    go: Mutex<Receiver<()>>,
}

impl SourceReader for Hung {
    fn discover(&self) -> Discovery {
        let file = DiscoveredFile {
            size: None,
            path: PathBuf::from("/hung.jsonl"),
            role: FileRole::Main,
            modified: None,
            archived: false,
        };
        Discovery { files: vec![file], failures: Vec::new() }
    }

    fn open(&self, _: &DiscoveredFile, _: Option<&Cursor>) -> io::Result<Option<Box<dyn RecordStream + '_>>> {
        let _ = self.reading.lock().unwrap().send(());
        // Dropping the test's end lets this and every later read through.
        let _ = self.go.lock().unwrap().recv();
        Ok(None)
    }

    fn strip_version(&self) -> u32 {
        1
    }

    fn watch_roots(&self) -> Vec<PathBuf> {
        Vec::new()
    }
}

struct Nothing;

impl SourceParser for Nothing {
    fn parse_version(&self) -> u32 {
        1
    }

    fn parse(&self, _: &str) -> ParsedRecord {
        ParsedRecord::default()
    }
}

/// An app whose one source is the hung file, recording what it hears changed.
struct App {
    adapters: Arc<[SourceAdapter]>,
    changes: Mutex<Vec<Changes>>,
}

impl Shell for Arc<App> {
    fn configure(&self, _: &BTreeMap<String, String>) -> Arc<[SourceAdapter]> {
        self.adapters.clone()
    }

    fn changed(&self, changes: Changes) {
        self.changes.lock().unwrap().push(changes);
    }

    fn synced(&self, _: &SyncReport) {}
}

/// Lets the hung read go and stops the writer however the test ends, so the scope can join it.
struct Release<'a> {
    writer: &'a BackgroundWriter,
    go: Option<SyncSender<()>>,
}

impl Drop for Release<'_> {
    fn drop(&mut self) {
        self.go = None;
        self.writer.request_shutdown();
    }
}

/// A runtime log event's code, stage and agent.
type Logged = (String, Option<String>, Option<String>);

/// The runtime log events `run` records on this thread.
fn logged(run: impl FnOnce()) -> Vec<Logged> {
    #[derive(Default)]
    struct Fields(Option<String>, Option<String>, Option<String>);
    impl tracing::field::Visit for Fields {
        fn record_str(&mut self, field: &tracing::field::Field, value: &str) {
            let slot = match field.name() {
                "event" => &mut self.0,
                "stage" => &mut self.1,
                "agent" => &mut self.2,
                _ => return,
            };
            *slot = Some(value.to_owned());
        }
        fn record_debug(&mut self, _: &tracing::field::Field, _: &dyn std::fmt::Debug) {}
    }
    struct Capture(Arc<Mutex<Vec<Logged>>>);
    impl<S: tracing::Subscriber> tracing_subscriber::Layer<S> for Capture {
        fn on_event(&self, event: &tracing::Event<'_>, _: Context<'_, S>) {
            let mut fields = Fields::default();
            event.record(&mut fields);
            if let Some(code) = fields.0 {
                self.0.lock().unwrap().push((code, fields.1, fields.2));
            }
        }
    }
    let events = Arc::new(Mutex::new(Vec::new()));
    let subscriber = tracing_subscriber::registry().with(Capture(Arc::clone(&events)));
    tracing::subscriber::with_default(subscriber, run);
    Arc::try_unwrap(events).unwrap().into_inner().unwrap()
}

#[test]
fn a_step_held_past_two_minutes_shows_as_stuck_once_and_clears_when_it_ends() {
    let data = tempfile::tempdir().unwrap();
    let (reading, read) = channel();
    let (go, held) = sync_channel(0);
    let adapter = SourceAdapter {
        id: AgentId("claude-code".into()),
        name: "Claude Code".into(),
        reader: Box::new(Hung { reading: Mutex::new(reading), go: Mutex::new(held) }),
        parser: Box::new(Nothing),
        resume: None,
        setup: crate::test_support::SETUP,
    };
    let app = Arc::new(App { adapters: vec![adapter].into(), changes: Mutex::default() });
    let host = crate::test_support::host(data.path());
    let (writer, wakes) = BackgroundWriter::new(data.path().into(), host, Vec::new().into());
    let heard = || app.changes.lock().unwrap().len();
    let events = logged(|| {
        std::thread::scope(|scope| {
            let (writer, shell) = (&writer, &app);
            let running = scope.spawn(move || Loop { writer, shell, wakes: &wakes }.run());
            let mut release = Release { writer, go: Some(go) };
            read.recv_timeout(Duration::from_secs(10)).expect("the read begins");
            let mut shown = None;
            for _ in 1..STALLED_AFTER {
                shown = tick(writer, &app, shown.as_ref());
            }
            assert_eq!(writer.stall(), None, "a step under two minutes is not stuck");
            let before = heard();
            shown = tick(writer, &app, shown.as_ref());
            let stuck = SyncStall {
                stage: SyncStage::Read,
                agent: Some("claude-code".into()),
                minutes: 2,
                edits_waiting: false,
            };
            assert_eq!(writer.stall(), Some(stuck.clone()));
            assert_eq!(app.changes.lock().unwrap()[before..], [Changes::SYNC], "the app hears it");

            let written = writer.write(|_| Ok(())).unwrap();
            for _ in 0..TICKS_PER_MINUTE {
                shown = tick(writer, &app, shown.as_ref());
            }
            assert_eq!(shown, Some(SyncStall { minutes: 3, edits_waiting: true, ..stuck }));

            // The drive answers again: the step ends, and so does the stall.
            release.go = None;
            written.wait().unwrap();
            let deadline = Instant::now() + Duration::from_secs(10);
            while !matches!(writer.state(), SyncState::Synced { .. }) {
                assert!(Instant::now() < deadline, "still {:?}", writer.state());
                std::thread::sleep(Duration::from_millis(10));
            }
            assert_eq!(writer.stall(), None);
            assert_eq!(tick(writer, &app, shown.as_ref()), None, "and the app hears so");
            drop(release);
            assert_eq!(running.join().unwrap(), None);
        });
    });
    let stalled: Vec<_> = events.into_iter().filter(|(code, ..)| code == "sync.stalled").collect();
    assert_eq!(stalled, [("sync.stalled".into(), Some("read".into()), Some("claude-code".into()))], "once");
}
