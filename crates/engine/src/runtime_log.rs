//! Local diagnostics contain only fixed event codes, levels and UTC timestamps. Neither tracing
//! fields nor panic payloads are formatted: they may contain paths, credentials or conversation text.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use catch_domain::Millis;

mod details;
pub use details::Details;
pub(crate) use details::LOW_DISK_SPACE;
use tracing::Subscriber;
use tracing_subscriber::{Layer, layer::Context, prelude::*};

const DAY_MILLIS: Millis = 86_400_000;
const DAYS: Millis = 10;
const DAILY_BYTES: u64 = 1_048_576;
const RECENT_ERRORS: usize = 20;
const REPEAT_MILLIS: Millis = 60_000;
const TARGET: &str = "catch_runtime";

/// The complete vocabulary persisted to disk. Add a code, never an error's display text.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Event {
    Started,
    Synced,
    SyncTimed,
    UiReady,
    UiResponsive,
    UiRenderFailed,
    UiProcessEnded,
    StoreOpenFailed,
    StoreNewerSchema,
    StoreMigrationChanged,
    BackupFailed,
    BackupSkipped,
    BackupUnreadableBlock,
    RestoreFailed,
    SyncFailed,
    SyncStalled,
    ChatRunWriteFailed,
    SourceReadFailed,
    WatchFailed,
    BackgroundSetupFailed,
    GroupingReadTimedOut,
    Panic,
    UncleanExit,
    CrashIsolated,
    WriterRestarted,
    WriterStopped,
}

impl Event {
    fn code(self) -> &'static str {
        match self {
            Self::Started => "runtime.started",
            Self::Synced => "sync.synced",
            Self::SyncTimed => "sync.timed",
            Self::UiReady => "ui.ready",
            Self::UiResponsive => "ui.responsive",
            Self::UiRenderFailed => "ui.render_failed",
            Self::UiProcessEnded => "ui.process_ended",
            Self::StoreOpenFailed => "store.open_failed",
            Self::StoreNewerSchema => "store.newer_schema",
            Self::StoreMigrationChanged => "store.migration_changed",
            Self::BackupFailed => "store.backup_failed",
            Self::BackupSkipped => "store.backup_skipped",
            Self::BackupUnreadableBlock => "store.backup_unreadable_block",
            Self::RestoreFailed => "store.restore_failed",
            Self::SyncFailed => "sync.failed",
            Self::SyncStalled => "sync.stalled",
            Self::ChatRunWriteFailed => "chat.run_write_failed",
            Self::SourceReadFailed => "source.read_failed",
            Self::BackgroundSetupFailed => "background.setup_failed",
            Self::WatchFailed => "watch.failed",
            Self::GroupingReadTimedOut => "grouping.read_timed_out",
            Self::Panic => "runtime.panic",
            Self::UncleanExit => "runtime.unclean_exit",
            Self::CrashIsolated => "runtime.crash_isolated",
            Self::WriterRestarted => "sync.restarted",
            Self::WriterStopped => "sync.stopped",
        }
    }

    fn from_code(code: &str) -> Option<Self> {
        match code {
            "runtime.started" => Some(Self::Started),
            "sync.synced" => Some(Self::Synced),
            "sync.timed" => Some(Self::SyncTimed),
            "ui.ready" => Some(Self::UiReady),
            "ui.responsive" => Some(Self::UiResponsive),
            "ui.render_failed" => Some(Self::UiRenderFailed),
            "ui.process_ended" => Some(Self::UiProcessEnded),
            "store.open_failed" => Some(Self::StoreOpenFailed),
            "store.newer_schema" => Some(Self::StoreNewerSchema),
            "store.migration_changed" => Some(Self::StoreMigrationChanged),
            "store.backup_failed" => Some(Self::BackupFailed),
            "store.backup_skipped" => Some(Self::BackupSkipped),
            "store.backup_unreadable_block" => Some(Self::BackupUnreadableBlock),
            "store.restore_failed" => Some(Self::RestoreFailed),
            "sync.failed" => Some(Self::SyncFailed),
            "sync.stalled" => Some(Self::SyncStalled),
            "chat.run_write_failed" => Some(Self::ChatRunWriteFailed),
            "source.read_failed" => Some(Self::SourceReadFailed),
            "background.setup_failed" => Some(Self::BackgroundSetupFailed),
            "watch.failed" => Some(Self::WatchFailed),
            "grouping.read_timed_out" => Some(Self::GroupingReadTimedOut),
            "runtime.panic" => Some(Self::Panic),
            "runtime.unclean_exit" => Some(Self::UncleanExit),
            "runtime.crash_isolated" => Some(Self::CrashIsolated),
            "sync.restarted" => Some(Self::WriterRestarted),
            "sync.stopped" => Some(Self::WriterStopped),
            _ => None,
        }
    }

    fn level(self) -> &'static str {
        if self.is_error() { "ERROR" } else { "INFO" }
    }

    fn is_error(self) -> bool {
        !matches!(self, Self::Started | Self::Synced | Self::SyncTimed | Self::UiReady | Self::UiResponsive)
    }
}

/// Records a known event through tracing. Error messages stay in their user-facing error UI.
pub fn record(event: Event) {
    record_with(event, &Details::default());
}

/// Records a known event with the closed [`Details`] that locate it.
pub fn record_with(event: Event, details: &Details) {
    let [cause, agent, stage, page, panic_at, timing] = details::KEYS.map(|key| details.get(key));
    if event.is_error() {
        tracing::error!(target: TARGET, event = event.code(), cause, agent, stage, page, panic_at);
    } else {
        tracing::info!(target: TARGET, event = event.code(), timing);
    }
}

/// The shell forwards a closed vocabulary; it never forwards JavaScript error strings.
pub fn report_ui_health(health: catch_domain::UiHealth, page: Option<catch_domain::UiPage>) {
    let details = page.map(Details::page).unwrap_or_default();
    record_with(
        match health {
            catch_domain::UiHealth::Ready => Event::UiReady,
            catch_domain::UiHealth::Responsive => Event::UiResponsive,
            catch_domain::UiHealth::RenderFailed => Event::UiRenderFailed,
        },
        &details,
    );
}

/// Receives the fixed code and validated details of a newly logged error.
pub type DiagnosticSink = Box<dyn Fn(&'static str, &[(&'static str, &str)]) + Send + Sync>;

/// Installs production logging before any background work or window creation. Failure to create a
/// file or install the subscriber is deliberately nonfatal. The hook never formats panic payloads.
/// The desktop passes its diagnostic sink when this build reports (ADR-0009).
pub fn init(data_dir: &Path, sink: Option<DiagnosticSink>) {
    let log = DiskLog::new(data_dir);
    // Isolated desktop smoke runs need evidence that each reloaded WebView rendered.
    #[cfg(all(debug_assertions, any(target_os = "macos", windows)))]
    let log = DiskLog {
        log_each_ui_ready: catch_domain::BuildChannel::current() == catch_domain::BuildChannel::Dev
            && std::env::var("CATCH_SMOKE_LOG_UI_READY").as_deref() == Ok("1"),
        ..log
    };
    let layer = LogLayer { log: Mutex::new(log), clock: now, sink };
    let filter = tracing_subscriber::filter::Targets::new().with_target(TARGET, tracing::Level::INFO);
    let _ = tracing_subscriber::registry().with(layer.with_filter(filter)).try_init();
    std::panic::set_hook(Box::new(|info| {
        let details = info.location().map(|at| Details::panic_site(at.file(), at.line())).unwrap_or_default();
        record_with(Event::Panic, &details);
        // Isolated debug-package CI needs the failing native frame. Never format the panic
        // payload, and compile this opt-in diagnostic out of every release build.
        #[cfg(debug_assertions)]
        if std::env::var("CATCH_SMOKE_BACKTRACE").as_deref() == Ok("1") {
            eprintln!("Catch smoke panic backtrace:\n{}", std::backtrace::Backtrace::force_capture());
        }
    }));
    record(Event::Started);
}

struct LogLayer {
    log: Mutex<DiskLog>,
    clock: fn() -> Millis,
    sink: Option<DiagnosticSink>,
}

impl<S: Subscriber> Layer<S> for LogLayer {
    fn on_event(&self, event: &tracing::Event<'_>, _: Context<'_, S>) {
        if event.metadata().target() != TARGET {
            return;
        }
        let mut known = KnownEvent::default();
        event.record(&mut known);
        let Some(code) = known.event else { return };
        // A panic on a logging path must not wait on its own mutex or recurse on an IO error.
        let written = self
            .log
            .try_lock()
            .is_ok_and(|mut log| log.write(code, &known.details, (self.clock)()).unwrap_or(false));
        // The log's once-a-minute limit applies to reports too, so a failing loop sends one a minute.
        if written
            && code.is_error()
            && code != Event::BackgroundSetupFailed
            && let Some(sink) = &self.sink
        {
            sink(code.code(), &known.details.pairs());
        }
    }
}

#[derive(Default)]
struct KnownEvent {
    event: Option<Event>,
    details: Details,
}

impl tracing::field::Visit for KnownEvent {
    fn record_str(&mut self, field: &tracing::field::Field, value: &str) {
        if field.name() == "event" {
            self.event = Event::from_code(value);
        } else {
            self.details.set(field.name(), value);
        }
    }

    fn record_debug(&mut self, _: &tracing::field::Field, _: &dyn std::fmt::Debug) {}
}

struct DiskLog {
    dir: PathBuf,
    pruned_day: Option<Millis>,
    /// When each code was last written with each set of details. Details are closed labels, so the
    /// map stays small, and a repeat of one failure never hides another with other details.
    last_written: BTreeMap<(Event, Details), Millis>,
    log_each_ui_ready: bool,
}

impl DiskLog {
    fn new(data_dir: &Path) -> Self {
        Self {
            dir: data_dir.join("logs"),
            pruned_day: None,
            last_written: BTreeMap::new(),
            log_each_ui_ready: false,
        }
    }

    /// Whether the line was written: a repeat within a minute, a busy file or a full day is not.
    fn write(&mut self, event: Event, details: &Details, at: Millis) -> std::io::Result<bool> {
        let day = at.div_euclid(DAY_MILLIS);
        let repeat = (event, details.clone());
        let limit_repeats = !self.log_each_ui_ready || event != Event::UiReady;
        if limit_repeats
            && self.last_written.get(&repeat).is_some_and(|last| {
                at >= *last && at.saturating_sub(*last) < REPEAT_MILLIS && last.div_euclid(DAY_MILLIS) == day
            })
        {
            return Ok(false);
        }
        fs::create_dir_all(&self.dir)?;
        if !fs::symlink_metadata(&self.dir)?.file_type().is_dir() {
            return Err(std::io::Error::other("log directory is not a plain directory"));
        }
        if self.pruned_day != Some(day) {
            self.prune(day);
            self.pruned_day = Some(day);
        }
        let path = self.dir.join(filename(day));
        if fs::symlink_metadata(&path).is_ok_and(|meta| !meta.file_type().is_file()) {
            return Err(std::io::Error::other("log destination is not a regular file"));
        }
        // Windows does not permit locking an append-only handle.
        let mut file = OpenOptions::new().create(true).read(true).append(true).open(path)?;
        // Multiple app instances may share a profile. Never wait for their logging IO.
        if file.try_lock().is_err() {
            return Ok(false);
        }
        let mut line = format!("{at} {} {}", event.level(), event.code());
        for (key, value) in details.pairs() {
            let _ = write!(line, " {key}={value}");
        }
        line.push('\n');
        if file.metadata()?.len().saturating_add(line.len() as u64) > DAILY_BYTES {
            return Ok(false);
        }
        file.write_all(line.as_bytes())?;
        self.last_written.insert(repeat, at);
        Ok(true)
    }

    fn prune(&self, today: Millis) {
        // An old file that cannot be removed must not block today's writable log. Retry cleanup
        // on the next launch or UTC day, without turning each new event into a failing sweep.
        let Ok(entries) = fs::read_dir(&self.dir) else { return };
        for entry in entries.flatten() {
            let Some(day) = file_day(&entry.file_name().to_string_lossy()) else { continue };
            // A backwards clock must not accumulate an unbounded set of future files either.
            if day <= today - DAYS || day > today {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
}

fn filename(day: Millis) -> String {
    let date = time::OffsetDateTime::from_unix_timestamp(day.saturating_mul(86_400))
        .map(|at| at.date().to_string())
        .unwrap_or_default();
    format!("catch-{date}.log")
}

fn file_day(name: &str) -> Option<Millis> {
    let date = name.strip_prefix("catch-")?.strip_suffix(".log")?;
    let format = time::macros::format_description!("[year]-[month]-[day]");
    let date = time::Date::parse(date, &format).ok()?;
    Some(date.midnight().assume_utc().unix_timestamp().div_euclid(86_400))
}

fn now() -> Millis {
    catch_domain::clock::now()
}

/// Adds the latest observation of each error code across restarts. Read-side validation prevents an edited file from
/// smuggling arbitrary text into a copied report; IO and malformed records never break diagnostics.
pub(crate) fn append_diagnostics(out: &mut String, data_dir: &Path, at: Millis) {
    let today = at.div_euclid(DAY_MILLIS);
    let mut recent = BTreeMap::<Event, Millis>::new();
    for day in (today - DAYS + 1)..=today {
        let path = data_dir.join("logs").join(filename(day));
        if !fs::symlink_metadata(&path).is_ok_and(|meta| meta.file_type().is_file()) {
            continue;
        }
        let Ok(file) = fs::File::open(path) else { continue };
        // Never read more than this app can write in a day, even if a file was replaced externally.
        for line in BufReader::new(file.take(DAILY_BYTES)).lines().map_while(Result::ok) {
            let Some((when, event)) = parse(&line) else { continue };
            if !event.is_error() || when.div_euclid(DAY_MILLIS) != day || when > at {
                continue;
            }
            // A noisy error never replaces a different failure in the copied report. Keep the
            // newest timestamp even if a clock adjustment put entries out of chronological order.
            recent.entry(event).and_modify(|seen| *seen = (*seen).max(when)).or_insert(when);
        }
    }
    out.push_str("\nRecent runtime errors (local, last 10 days; latest per code, up to 20):\n");
    if recent.is_empty() {
        out.push_str("  none recorded (logging is best effort)\n");
    }
    let mut recent: Vec<_> = recent.into_iter().map(|(event, when)| (when, event)).collect();
    recent.sort_unstable();
    let start = recent.len().saturating_sub(RECENT_ERRORS);
    for (when, event) in recent.into_iter().skip(start) {
        let _ = writeln!(out, "  {} ERROR {}", super::health::utc(when), event.code());
    }
}

/// A line this app writes: time, level, code and valid details. Anything else is not trusted.
fn parse(line: &str) -> Option<(Millis, Event)> {
    let mut fields = line.split_whitespace();
    let when = fields.next()?.parse().ok()?;
    let level = fields.next()?;
    let event = Event::from_code(fields.next()?)?;
    let mut details = Details::default();
    let valid = fields.all(|field| field.split_once('=').is_some_and(|(key, value)| details.set(key, value)));
    (valid && level == event.level()).then_some((when, event))
}

#[cfg(test)]
mod tests;
