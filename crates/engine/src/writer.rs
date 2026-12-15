//! The background writer of an app that runs (ADR-0001 §8, §10). It takes the writer lock, waiting
//! while `catch sync` holds it, then syncs at start, whenever the agents' files change, when the
//! user retries, and every interval as a fallback. Changes the user makes are written by the same
//! thread, on the engine that holds the writer, so one writer serves both.
//!
//! An app composes it: [`Shell`] says how saved source directories become adapters and hears when
//! what the app shows changed; the app forwards the user's requests to [`BackgroundWriter`].

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{SyncSender, sync_channel};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use catch_domain::{Changes, HostEnv, SyncFailure, SyncState, WatchProblem};
use catch_source::SourceAdapter;
use catch_store::{BackupRun, Reader, RecoveryRequest, StoreError, Writer};

use crate::breadcrumb::Breadcrumbs;
use crate::health::SyncRuns;
use crate::steps::Steps;
use crate::{Engine, EngineError, SyncProgress, SyncReport, Waiting};
use catch_domain::shutdown::Shutdown;

impl From<&EngineError> for SyncFailure {
    fn from(error: &EngineError) -> Self {
        match error.issue() {
            Err(error) => error.into(),
            Ok(reason) => Self::Engine { reason },
        }
    }
}

mod chat_runs;
mod edits;
mod input_receipts;
mod quarantine;
mod recovery;
mod restart;
mod restore;
mod run;
mod stall;
mod status;
mod wakes;
use edits::Edits;
pub use edits::{WriteError, Written};
pub use restore::NoRecovery;
pub use wakes::Wakes;
use wakes::{WakeFlags, ring};

/// The completed sync and the separate outcome of its scheduled backup (ADR-0008).
pub struct SyncOutcome {
    pub report: SyncReport,
    pub backup: Result<BackupRun, StoreError>,
}

/// Syncs configured sources once and backs up after success. `synced` sees the result before the
/// potentially slow backup; explicit isolation retries are handled by the caller that requested one.
pub fn sync_once(
    engine: &mut Engine,
    on_batch: impl FnMut(SyncProgress),
    synced: impl FnOnce(&SyncReport, &SyncRuns),
) -> Result<SyncOutcome, EngineError> {
    let report = engine.sync_with(on_batch)?;
    synced(&report, engine.runs());
    let backup = engine.back_up_if_due();
    Ok(SyncOutcome { report, backup })
}

/// What the writer needs from the app that runs it. The writer's thread and the timer that watches
/// it for a step that runs long both tell it what changed.
pub trait Shell: Send + Sync + 'static {
    /// The adapters that read the agents' files given the source directories the user saved, keyed
    /// by agent. Whatever else of the app reads sources, such as the chats it starts, follows the
    /// same configuration from here.
    fn configure(&self, directories: &BTreeMap<String, String>) -> Arc<[SourceAdapter]>;

    /// The configured home for managed Skills, only for shells that maintain them.
    fn skill_host(&self, _directories: &BTreeMap<String, String>) -> Option<HostEnv> {
        None
    }

    /// What the app shows changed, as `changes` names it; the app reloads what that can affect.
    fn changed(&self, changes: Changes);

    /// Tells the shell which edits ran in the batch, when it tracks receipts.
    fn edits_changed(&self, changes: Changes, _receipts: Vec<String>) {
        self.changed(changes);
    }

    /// A sync finished, reading what `report` counts; the app may count it (ADR-0009).
    fn synced(&self, report: &SyncReport);
}

/// What readers found that only the writer can check, since the last recovery from backups.
#[derive(Default)]
struct Reports {
    recoveries: u64,
    request: Option<RecoveryRequest>,
}

/// A one-shot job gives way between files/batches when its installation or desired state changes.
/// The current transaction may finish; interrupted collection never records a complete read.
pub fn sync_once_while(
    engine: &mut Engine,
    mut permitted: impl FnMut() -> bool,
) -> Result<Option<SyncOutcome>, EngineError> {
    let pass = engine.sync_until(
        |_| {},
        || {
            if permitted() { Waiting::Nothing } else { Waiting::Shutdown }
        },
    )?;
    let crate::SyncPass::Finished(report) = pass else { return Ok(None) };
    let backup = if permitted() { engine.back_up_if_due() } else { Ok(BackupRun::NotDue) };
    Ok(Some(SyncOutcome { report, backup }))
}

/// The writer's state shared with the app: what it shows, and the requests it hands the thread.
pub struct BackgroundWriter {
    default_markdown: bool,
    data_dir: PathBuf,
    host: HostEnv,
    /// The agents' adapters as the saved source directories configure them, shared with whatever
    /// reads without the writer.
    adapters: Mutex<Arc<[SourceAdapter]>>,
    state: Mutex<SyncState>,
    /// The engine's record of the syncs, as of the last one that finished.
    runs: Mutex<SyncRuns>,
    /// Why changes to the agents' files wait for the periodic sync, while they do.
    watch_problem: Mutex<Option<WatchProblem>>,
    edits: Mutex<Edits>,
    reports: Mutex<Reports>,
    flags: Arc<WakeFlags>,
    bell: SyncSender<()>,
    shutdown: Arc<Shutdown>,
    /// The step the thread is on, shared with each engine it opens and with the timer.
    steps: Arc<Steps>,
    /// The breadcrumb lanes of every engine the thread opens: a recovery opens another engine
    /// while work the last one started can go on, and quitting reaches that work's lanes too.
    breadcrumbs: Mutex<Option<Arc<Breadcrumbs>>>,
    /// The wait before the first restart after a panic; each later one waits four times longer.
    restart_backoff: Duration,
    /// How long a run that synced must last before a panic starts the count of restarts again.
    restart_stable: Duration,
    /// A sync finished since the last panic, so the writer got past what made it panic then.
    synced_since_panic: AtomicBool,
    /// This launch's chat turns that have not ended, and the starts and ends waiting to be written.
    chat_runs: Mutex<chat_runs::LaunchRuns>,
    input_receipts: Mutex<std::collections::VecDeque<catch_domain::InputReceipt>>,
}

impl BackgroundWriter {
    /// Create a library on desktop startup for profiles that have never configured one.
    pub fn with_default_markdown_library(mut self) -> Self {
        self.default_markdown = true;
        self
    }

    /// The writer for `data_dir`, not yet started; `adapters` serve until it reads the saved
    /// source directories. The thread that [`start`](Self::start) runs listens on the wakes.
    pub fn new(data_dir: PathBuf, host: HostEnv, adapters: Arc<[SourceAdapter]>) -> (Self, Wakes) {
        let flags = Arc::new(WakeFlags::default());
        let (bell, rung) = sync_channel(1);
        let wakes = Wakes { flags: Arc::clone(&flags), bell: rung };
        let writer = Self {
            default_markdown: false,
            data_dir,
            host,
            adapters: Mutex::new(adapters),
            state: Mutex::new(SyncState::Starting),
            runs: Mutex::default(),
            watch_problem: Mutex::default(),
            edits: Mutex::new(Edits::Refused),
            reports: Mutex::default(),
            flags,
            bell,
            shutdown: Arc::default(),
            steps: Arc::default(),
            breadcrumbs: Mutex::default(),
            restart_backoff: restart::RESTART_BACKOFF,
            restart_stable: restart::RESTART_STABLE,
            synced_since_panic: AtomicBool::new(false),
            chat_runs: Mutex::default(),
            input_receipts: Mutex::default(),
        };
        (writer, wakes)
    }

    /// Starts the thread that opens the writer and syncs until the app closes.
    pub fn start(self: &Arc<Self>, wakes: Wakes, shell: impl Shell) {
        run::start(Arc::clone(self), wakes, shell);
    }

    pub(crate) fn data_dir(&self) -> &std::path::Path {
        &self.data_dir
    }

    pub fn adapters(&self) -> Arc<[SourceAdapter]> {
        self.adapters.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    pub fn state(&self) -> SyncState {
        self.state.lock().map_or(SyncState::Starting, |state| state.clone())
    }

    pub fn runs(&self) -> SyncRuns {
        self.runs.lock().map(|runs| runs.clone()).unwrap_or_default()
    }

    pub fn watch_problem(&self) -> Option<WatchProblem> {
        self.watch_problem.lock().ok().and_then(|problem| problem.clone())
    }

    /// Refuses new changes and asks the thread to stop; the returned shutdown confirms once it has
    /// dropped the writer.
    pub fn request_shutdown(&self) -> Arc<Shutdown> {
        // Work that goes on until the process ends is no crash.
        if let Some(breadcrumbs) = &*self.breadcrumbs.lock().unwrap_or_else(PoisonError::into_inner) {
            breadcrumbs.quit();
        }
        let mut edits = self.edits.lock().unwrap_or_else(PoisonError::into_inner);
        self.shutdown.close();
        *edits = Edits::Stopped;
        ring(&self.flags.stop, &self.bell);
        self.shutdown.clone()
    }

    /// The lanes for an engine over `store`, opened with the first one, which takes over the
    /// strikes of processes that ended; gone at once when the app is already quitting.
    fn breadcrumbs(&self, store: &Writer) -> Arc<Breadcrumbs> {
        let mut breadcrumbs = self.breadcrumbs.lock().unwrap_or_else(PoisonError::into_inner);
        let breadcrumbs = breadcrumbs.get_or_insert_with(|| Arc::new(Breadcrumbs::open(store.data_dir())));
        if self.shutdown.is_closing() {
            breadcrumbs.quit();
        }
        Arc::clone(breadcrumbs)
    }

    /// The user asked to read every source again, isolated files included.
    pub fn request_rescan(&self) {
        self.flags.clear_quarantine.store(true, Ordering::SeqCst);
        ring(&self.flags.rescan, &self.bell);
    }

    /// The user asked to try again; it counts only while the last attempt hit a problem. The sync
    /// shows as starting before this returns, so a read of the state after it answers the request
    /// even before the thread wakes.
    pub fn request_retry(&self) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        if state.can_retry() {
            *state = SyncState::Starting;
            self.flags.clear_quarantine.store(true, Ordering::SeqCst);
            ring(&self.flags.retry, &self.bell);
        }
    }

    /// Runs `query` on a reader of the writer's data. A failure that shows damage also asks the
    /// writer to check its databases, since only the writer repairs them, before the error goes
    /// back to the caller.
    pub fn read<T, E>(&self, query: impl FnOnce(&Reader) -> Result<T, E>) -> Result<T, E>
    where
        E: From<StoreError> + std::error::Error + 'static,
    {
        let recoveries = self.reports().recoveries;
        let result = Reader::open(&self.data_dir).map_err(E::from).and_then(|reader| query(&reader));
        if let Err(error) = &result
            && let Some(request) = RecoveryRequest::from_error(error)
        {
            self.report(request, recoveries);
        }
        result
    }

    /// Asks the thread to check and repair the databases before the next change it writes.
    pub fn request_recovery(&self, request: RecoveryRequest) {
        let recoveries = self.reports().recoveries;
        self.report(request, recoveries);
    }

    /// Files what a read that began after `recoveries` recoveries from backups found. A read that
    /// began before the last one saw data that recovery replaced or repaired: its report would
    /// fence the writer that opens after it.
    fn report(&self, request: RecoveryRequest, recoveries: u64) {
        let mut reports = self.reports();
        if reports.recoveries != recoveries {
            return;
        }
        request.merge_into(&mut reports.request);
        drop(reports);
        ring(&self.flags.recovery, &self.bell);
    }

    fn reports(&self) -> std::sync::MutexGuard<'_, Reports> {
        self.reports.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A recovery from backups replaced or repaired the damaged data: what readers reported of
    /// it before is about data that is no longer there.
    fn recovered(&self) {
        let mut reports = self.reports();
        reports.recoveries += 1;
        reports.request = None;
    }

    /// What waits for the thread while it syncs.
    fn waiting(&self) -> Waiting {
        if self.shutdown.is_closing() {
            Waiting::Shutdown
        } else if self.edits_queued() || self.chat_runs_queued() || self.input_receipts_queued() {
            Waiting::Edits
        } else {
            Waiting::Nothing
        }
    }

    fn on_change(&self) -> impl Fn() + Send + Sync + 'static {
        let (flags, bell) = (Arc::clone(&self.flags), self.bell.clone());
        move || ring(&flags.changed, &bell)
    }
}

#[cfg(test)]
mod give_way_tests;
#[cfg(all(test, unix))]
mod late_read_tests;
#[cfg(test)]
mod restart_tests;
#[cfg(test)]
mod retry_tests;
#[cfg(test)]
mod stall_tests;
#[cfg(test)]
mod tests;
