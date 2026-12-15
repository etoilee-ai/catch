//! The writer's thread: it opens the writer, waiting while another process holds it, then syncs
//! and writes the user's changes until the app closes or the store is damaged.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::mpsc::channel;
use std::sync::{Arc, PoisonError};
use std::time::{Duration, Instant};

use catch_domain::{Changes, SyncFailure, SyncStage, SyncState};
use catch_source::SourceAdapter;
use catch_store::{Reader, StoreError, Writer};

use super::recovery::Recovery;
use super::status::{DataAnnouncements, completed, progress, record_timing};
use super::wakes::Wake;
use super::{BackgroundWriter, Shell, Wakes, quarantine, stall};
use crate::health::SyncRuns;
use crate::runtime_log::{Details, Event, record, record_with};
use crate::{Engine, EngineError, SyncPass, Waiting};

pub(super) const INTERVAL: Duration = Duration::from_secs(30);
const LOCK_RETRY: Duration = Duration::from_secs(2);

/// What the thread works with: the state it shares with the app, the app, and its wakes.
pub(super) struct Loop<'a> {
    pub(super) writer: &'a BackgroundWriter,
    pub(super) shell: &'a dyn Shell,
    pub(super) wakes: &'a Wakes,
}

pub(super) fn start(writer: Arc<BackgroundWriter>, wakes: Wakes, shell: impl Shell) {
    let Ok(work) = writer.shutdown.admit() else { return };
    let shell: Arc<dyn Shell> = Arc::new(shell);
    // The thread holds `alive` until it ends, however it ends, and the timer stops with it.
    let (alive, ended) = channel::<()>();
    stall::start(Arc::clone(&writer), Arc::clone(&shell), ended);
    std::thread::spawn(move || {
        let _alive = alive;
        let running = Loop { writer: &writer, shell: &*shell, wakes: &wakes };
        running.supervise();
        // Nothing runs any more, so no step can be stuck.
        writer.steps.idle();
        // Every run, those that panicked too, dropped its watcher, debouncer, engine and writer.
        if writer.shutdown.is_closing() {
            running.set(SyncState::Failed {
                reason: SyncFailure::Stopping,
                retryable: false,
                recovery: None,
            });
        }
        work.confirm();
    });
}

impl Loop<'_> {
    pub(super) fn set(&self, state: SyncState) {
        self.set_after(state, false);
    }

    /// Publishes `state`, reached after an attempt that `wrote` what the app shows or not.
    pub(super) fn set_after(&self, state: SyncState, wrote: bool) {
        if matches!(state, SyncState::Synced { .. } | SyncState::SyncedWithErrors { .. }) {
            self.writer.synced_since_panic.store(true, Ordering::SeqCst);
        }
        if let Ok(mut current) = self.writer.state.lock() {
            // A retry asked for while this attempt ran was shown starting; a problem it answers
            // keeps it so until the retry runs.
            let retrying = state.can_retry() && self.writer.flags.retry.load(Ordering::SeqCst);
            *current = if retrying { SyncState::Starting } else { state };
        }
        // An app that is not listening yet reads the state when it loads.
        self.shell.changed(Changes { data: wrote, ..Changes::SYNC });
    }

    pub(super) fn closing(&self) -> bool {
        self.writer.shutdown.is_closing()
    }

    fn publish_runs(&self, latest: &SyncRuns) {
        if let Ok(mut runs) = self.writer.runs.lock() {
            runs.clone_from(latest);
        }
    }

    /// Called right after an attempt published its result.
    pub(super) fn wait_for_sync(&self) {
        self.writer.steps.idle();
        if self.wakes.next(&self.writer.state(), INTERVAL) == Some(Wake::Retry) {
            self.set(SyncState::Starting);
        }
    }

    /// Applies the same saved configuration to browsing, syncing and whatever else of the app
    /// reads sources.
    pub(super) fn configure_sources(&self, directories: &BTreeMap<String, String>) -> Arc<[SourceAdapter]> {
        let adapters = self.shell.configure(directories);
        *self.writer.adapters.lock().unwrap_or_else(PoisonError::into_inner) = adapters.clone();
        adapters
    }

    fn configure_writer(&self, engine: &mut Engine, directories: &BTreeMap<String, String>) {
        engine.set_adapters(self.configure_sources(directories));
        engine.skills = self.shell.skill_host(directories).map(|host| {
            crate::agent_skill::Profile::open(host, engine.adapters.clone(), engine.store.data_dir())
        });
    }

    fn wait_with_documents(&self, engine: &mut Engine) -> Result<(), EngineError> {
        if engine.reader().collection_paused()? {
            self.wait_for_sync();
            return Ok(());
        }
        let deadline = Instant::now() + INTERVAL;
        let (flags, bell) = (Arc::clone(&self.writer.flags), self.writer.bell.clone());
        let wake: Arc<dyn Fn() + Send + Sync> = Arc::new(move || super::wakes::ring(&flags.extracted, &bell));
        while !self.closing() {
            self.writer.steps.begin(SyncStage::Documents, None);
            let before = engine.store.total_changes();
            let result = engine.index_documents(Arc::clone(&wake));
            if engine.store.total_changes() != before {
                self.shell.changed(Changes::BODIES);
            }
            let working = result?;
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            // A worker abandoned by a recovered engine can still own the global slot.
            let wait = if working { remaining.min(Duration::from_millis(100)) } else { remaining };
            self.writer.steps.idle();
            match self.wakes.next(&self.writer.state(), wait) {
                Some(Wake::Extracted) => {}
                None if working => {}
                Some(Wake::Retry) => {
                    self.set(SyncState::Starting);
                    break;
                }
                _ => break,
            }
        }
        Ok(())
    }

    /// One sync, giving way between files when the app closes or the user's changes wait. Each
    /// batch is in the store when the app hears of it, so its reload shows it. Only a sync with
    /// more than one batch to import reports progress, whatever started it, and only after a batch
    /// archived records.
    fn sync(&self, engine: &mut Engine) -> Result<SyncPass, EngineError> {
        let mut data = DataAnnouncements::default();
        let pass = engine.sync_until_notifying(
            |reached| self.set_after(progress(reached), data.due(Instant::now())),
            || self.writer.waiting(),
            || self.shell.changed(Changes::SYNC),
        )?;
        if let SyncPass::Finished(report) = &pass {
            record_timing(&self.writer.steps.take_spent());
            self.publish_runs(engine.runs());
            self.shell.synced(report);
            self.set_after(completed(report), report.changed);
            // After a sync that succeeded, as `sync_once` does (ADR-0008), unless the app closes or
            // changes wait: copying the archive can take long, and the next sync backs up instead.
            // Failures are logged and retried by the engine, independent of the sync.
            if self.writer.waiting() == Waiting::Nothing {
                let _ = engine.back_up_if_due();
                // The runs now hold what the backup did, which the diagnostics show.
                self.publish_runs(engine.runs());
            }
        }
        Ok(pass)
    }

    /// Opens the writer and syncs until it stops. Returns the damaged database that stopped it, if
    /// any.
    pub(super) fn run(&self) -> Option<PathBuf> {
        let (store, mut directories) = match self.open() {
            Ok(opened) => opened,
            Err(damaged) => return damaged,
        };
        let breadcrumbs = self.writer.breadcrumbs(&store);
        let mut engine = Engine::with_breadcrumbs(store, Vec::new(), self.writer.host.clone(), breadcrumbs);
        if self.writer.default_markdown
            && let Err(error) = crate::markdown_library::ensure_default(engine.store.data_dir())
        {
            tracing::warn!(%error, "could not initialize Markdown library");
        }
        engine.steps = Arc::clone(&self.writer.steps);
        self.configure_writer(&mut engine, &directories);
        // A working directory that answers after grouping gave up on it is grouped by a sync
        // started at once, as a change to the agents' files is, not by the periodic one.
        engine.wake_on_late_reads(self.writer.on_change());
        // Only turns of earlier launches end: a writer opened again after a panic or a recovery
        // leaves this launch's, whose starts and ends it writes when it takes changes.
        if self.writer.end_earlier_launches_runs(&mut engine).is_err() {
            record(Event::ChatRunWriteFailed);
        }
        // Opening may have created, migrated or restored the databases, and chat runs ended: what
        // was read before, or failed to be, is read again.
        self.shell.changed(Changes::DATA.and(Changes::EDITS).and(Changes::CHATS));
        let _accepting = self.writer.accept_edits();
        // Started before the first sync, so nothing written while it runs is missed. What cannot be
        // watched, the periodic sync still finds, only later.
        self.writer.steps.begin(SyncStage::Discover, None);
        let mut watch = engine.watch(self.writer.on_change());
        self.publish_watch(&watch);
        let mut recovery = Recovery::default();
        loop {
            if self.closing() || !recovery.before_edits(self, &mut engine) {
                break;
            }
            let edited = self.writer.run_edits(&mut engine);
            // The changes are written whatever follows, so every way on announces them: after the
            // sources follow the saved directories, which a reload of their locations reads, or
            // when reading those directories fails.
            let announce_edits = || {
                if edited.changes.any() {
                    self.shell.edits_changed(edited.changes, edited.receipts);
                }
            };
            self.writer.steps.begin(SyncStage::Open, None);
            match engine.source_directories() {
                Ok(updated) if updated != directories => {
                    directories = updated;
                    self.configure_writer(&mut engine, &directories);
                    self.writer.steps.begin(SyncStage::Discover, None);
                    watch = engine.watch(self.writer.on_change());
                    self.publish_watch(&watch);
                    announce_edits();
                    self.set(SyncState::Starting);
                }
                Ok(_) => announce_edits(),
                Err(error) => {
                    announce_edits();
                    let terminal = error.is_terminal();
                    recovery.after_writer_failure(self, &EngineError::Store(error), !terminal);
                    if terminal {
                        break;
                    }
                    self.wait_for_sync();
                    continue;
                }
            }
            let result =
                quarantine::retry_requested(self.writer, &mut engine).and_then(|()| self.sync(&mut engine));
            match result {
                Ok(SyncPass::Finished(_)) => {}
                // The changes run next and the next pass reads on; the state the app shows, such
                // as how far an import got, stays until that pass says more.
                Ok(SyncPass::Interrupted { changed }) => {
                    if changed {
                        self.shell.changed(Changes::DATA);
                    }
                    continue;
                }
                Err(error) => {
                    self.publish_runs(engine.runs());
                    if error.is_terminal() {
                        record_with(Event::SyncFailed, &Details::cause(&error));
                        // Batches before the failure may be written.
                        self.set_after(SyncState::failed((&error).into(), false), true);
                        break;
                    }
                    recovery.after_writer_failure(self, &error, true);
                }
            }
            if self.closing() {
                break;
            }
            self.writer.steps.begin(SyncStage::Discover, None);
            watch.refresh();
            self.publish_watch(&watch);
            if let Err(error) = self.wait_with_documents(&mut engine) {
                let terminal = error.is_terminal();
                recovery.after_writer_failure(self, &error, !terminal);
                if terminal {
                    break;
                }
                self.wait_for_sync();
            }
        }
        engine.damaged_store().map(Path::to_path_buf)
    }

    /// The writer and the saved source directories, once the writer lock is free. Fails with the
    /// damaged database, if that is why, when only an update, a restore or a restart can help.
    fn open(&self) -> Result<(Writer, BTreeMap<String, String>), Option<PathBuf>> {
        let data_dir = &self.writer.data_dir;
        let mut visible_directories = None;
        loop {
            if self.closing() {
                return Err(None);
            }
            self.writer.steps.begin(SyncStage::Open, None);
            match Writer::open(data_dir).and_then(|writer| {
                let directories = writer.reader().source_directories()?;
                Ok((writer, directories))
            }) {
                Ok(opened) => return Ok(opened),
                Err(StoreError::Locked(_)) => {
                    // Viewing sources or starting an indexed chat does not require the writer.
                    if let Ok(saved) = Reader::open(data_dir).and_then(|reader| reader.source_directories())
                        && visible_directories.as_ref() != Some(&saved)
                    {
                        self.configure_sources(&saved);
                        visible_directories = Some(saved);
                    }
                    self.set(SyncState::WaitingForWriter);
                    self.writer.steps.idle();
                    if !self.closing() {
                        let _ = self.wakes.bell.recv_timeout(LOCK_RETRY);
                    }
                }
                Err(error) => {
                    let event = match error {
                        StoreError::NewerSchema { .. } => Event::StoreNewerSchema,
                        StoreError::MigrationChanged { .. } => Event::StoreMigrationChanged,
                        _ => Event::StoreOpenFailed,
                    };
                    record_with(event, &Details::store_cause(&error));
                    // Only an update or a restore fixes these; retrying would not. A full disk or a
                    // briefly unavailable file can clear up: keep trying and say why.
                    let terminal = error.is_terminal();
                    self.set(SyncState::failed((&error).into(), !terminal));
                    if terminal {
                        return Err(if let StoreError::Damaged { path } = error { Some(path) } else { None });
                    }
                    self.wait_for_sync();
                }
            }
        }
    }
}
