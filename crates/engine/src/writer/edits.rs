//! Changes the user makes, queued for the thread that holds the writer.

use std::sync::PoisonError;
use std::sync::mpsc::{Receiver, sync_channel};

use catch_domain::{Changes, SyncStage, WriteRefusal};

use super::{BackgroundWriter, ring};
use crate::{Edit, Engine, EngineError};

/// A change as the thread runs it: on its engine, or told why it was not written.
type EditCallback = Box<dyn FnOnce(Result<&mut Engine, WriteRefusal>) + Send>;

pub(super) struct QueuedEdit {
    changes: Changes,
    receipt: Option<String>,
    edit: EditCallback,
}

pub(super) struct AppliedEdits {
    pub(super) changes: Changes,
    pub(super) receipts: Vec<String>,
}

/// Changes waiting for the thread. They are refused while it does not hold the writer, so a change
/// never waits on `catch sync` or on a store that cannot be opened, and once it has ended. Each
/// accepted change names what it changes of what the app shows.
pub(super) enum Edits {
    Refused,
    Accepted(Vec<QueuedEdit>),
    Recovering(WriteRefusal),
    Stopped,
}

impl Edits {
    /// Why a change is refused now, if it is; `state` is what the sync shows.
    fn refusal(&self, state: impl FnOnce() -> catch_domain::SyncState) -> Option<WriteRefusal> {
        match self {
            Edits::Accepted(_) => None,
            Edits::Refused => Some(WriteRefusal::from_state(&state())),
            Edits::Recovering(reason) => Some(reason.clone()),
            Edits::Stopped => Some(WriteRefusal::SyncStopped),
        }
    }
}

/// Why a change the user made was not written.
#[derive(Debug, thiserror::Error)]
pub enum WriteError {
    /// The writer could not take the change; the app says what the user can do.
    #[error("the writer refused the change: {0:?}")]
    Refused(WriteRefusal),
    /// The change ran and failed.
    #[error(transparent)]
    Failed(EngineError),
}

/// A change the writer accepted, whose result comes once it is written.
pub struct Written<T>(Receiver<Result<T, WriteError>>);

impl<T> Written<T> {
    /// Waits until the writer wrote the change or refused it.
    pub fn wait(self) -> Result<T, WriteError> {
        self.0.recv().unwrap_or_else(|_| Err(WriteError::Refused(WriteRefusal::SyncStopped)))
    }
}

/// Held by the thread while it accepts changes. However the thread ends, unwinding included,
/// dropping this refuses further changes and drops the queued ones, whose callers then hear that
/// nothing was written instead of waiting for a thread that is gone.
pub(super) struct AcceptingEdits<'a>(&'a BackgroundWriter);

impl Drop for AcceptingEdits<'_> {
    fn drop(&mut self) {
        *self.0.edits.lock().unwrap_or_else(PoisonError::into_inner) = Edits::Stopped;
    }
}

impl BackgroundWriter {
    /// Hands `change` to the thread, which runs it once the sync it may be running gives way, hands
    /// its result to `done` and tells the app that `changes` changed. While the app does not hold the
    /// writer, says why instead. Every change the user makes enters the store here, through
    /// [`Engine::edit`]; chat runs take the same way from their own queue (`record_chat_run`).
    pub fn submit<T>(
        &self,
        changes: Changes,
        change: impl FnOnce(&mut Edit<'_>) -> Result<T, EngineError> + Send + 'static,
        done: impl FnOnce(Result<T, WriteError>) + Send + 'static,
    ) -> Result<(), WriteRefusal> {
        self.queue(QueuedEdit {
            changes,
            receipt: None,
            edit: Box::new(move |engine| done(run_change(engine, change))),
        })
    }

    /// Runs a user's edit and provides a handle that waits for the result.
    pub fn write<T: Send + 'static>(
        &self,
        change: impl FnOnce(&mut Edit<'_>) -> Result<T, EngineError> + Send + 'static,
    ) -> Result<Written<T>, WriteRefusal> {
        self.write_with_receipt(None, change)
    }

    /// Includes the caller's receipt in the notification for the batch that runs this edit.
    pub fn write_with_receipt<T: Send + 'static>(
        &self,
        receipt: Option<String>,
        change: impl FnOnce(&mut Edit<'_>) -> Result<T, EngineError> + Send + 'static,
    ) -> Result<Written<T>, WriteRefusal> {
        let (reply, answer) = sync_channel(1);
        // The caller may have stopped waiting; the change is written either way.
        self.queue(QueuedEdit {
            changes: Changes::EDITS,
            receipt,
            edit: Box::new(move |engine| drop(reply.send(run_change(engine, change)))),
        })?;
        Ok(Written(answer))
    }

    fn queue(&self, edit: QueuedEdit) -> Result<(), WriteRefusal> {
        let refused = match self.edits.lock() {
            Ok(mut edits) => match &mut *edits {
                Edits::Accepted(queue) => {
                    queue.push(edit);
                    None
                }
                refused => refused.refusal(|| self.state()),
            },
            Err(_) => Some(WriteRefusal::SyncStopped),
        };
        if let Some(reason) = refused {
            return Err(reason);
        }
        ring(&self.flags.edited, &self.bell);
        Ok(())
    }

    /// Why a change made now would be refused, if it would be.
    pub(super) fn refusal(&self) -> Option<WriteRefusal> {
        match self.edits.lock() {
            Ok(edits) => edits.refusal(|| self.state()),
            Err(_) => Some(WriteRefusal::SyncStopped),
        }
    }

    pub(super) fn accept_edits(&self) -> AcceptingEdits<'_> {
        let mut edits = self.edits.lock().unwrap_or_else(PoisonError::into_inner);
        if !self.shutdown.is_closing() {
            *edits = Edits::Accepted(Vec::new());
        }
        AcceptingEdits(self)
    }

    /// Whether changes wait for the thread, which a sync gives way to.
    pub(super) fn edits_queued(&self) -> bool {
        let edits = self.edits.lock().unwrap_or_else(PoisonError::into_inner);
        matches!(&*edits, Edits::Accepted(queue) if !queue.is_empty())
    }

    pub(super) fn take_edits(&self) -> Vec<QueuedEdit> {
        match self.edits.lock() {
            Ok(mut edits) => match &mut *edits {
                Edits::Accepted(queue) => std::mem::take(queue),
                Edits::Refused | Edits::Recovering(_) | Edits::Stopped => Vec::new(),
            },
            Err(_) => Vec::new(),
        }
    }

    /// Runs the changes queued since the last time, in order; returns what those that ran change.
    pub(super) fn run_edits(&self, engine: &mut Engine) -> AppliedEdits {
        let mut applied = AppliedEdits { changes: Changes::NONE, receipts: Vec::new() };
        // Whenever the writer takes changes, on a writer opened again or after a recovery too, the
        // chat runs that waited for it are written first.
        if self.write_chat_runs(engine) {
            applied.changes = Changes::CHATS;
        }
        if self.write_input_receipts(engine) {
            applied.changes = applied.changes.and(Changes::SYNC);
        }
        for QueuedEdit { changes, receipt, edit } in self.take_edits() {
            if self.shutdown.is_closing() {
                break;
            }
            self.steps.begin(SyncStage::Edits, None);
            // A change that failed may have written part of itself, so it counts as well.
            edit(Ok(engine));
            applied.changes = applied.changes.and(changes);
            applied.receipts.extend(receipt);
        }
        applied
    }

    /// Answers the queued changes with `reason` and refuses new ones until recovery succeeds.
    pub(super) fn refuse_during_recovery(&self, reason: &WriteRefusal) {
        let pending = {
            let mut edits = self.edits.lock().unwrap_or_else(PoisonError::into_inner);
            if matches!(*edits, Edits::Stopped) {
                return;
            }
            match std::mem::replace(&mut *edits, Edits::Recovering(reason.clone())) {
                Edits::Accepted(queue) => queue,
                _ => Vec::new(),
            }
        };
        for queued in pending {
            (queued.edit)(Err(reason.clone()));
        }
    }

    /// After a panic, until the writer takes changes again they are refused as `refused` says,
    /// unless the app is closing, which refuses them for good.
    pub(super) fn refuse_until_restarted(&self, refused: Edits) {
        let mut edits = self.edits.lock().unwrap_or_else(PoisonError::into_inner);
        if !self.shutdown.is_closing() {
            *edits = refused;
        }
    }

    pub(super) fn allow_after_recovery(&self) {
        let mut edits = self.edits.lock().unwrap_or_else(PoisonError::into_inner);
        if matches!(*edits, Edits::Recovering(_)) {
            *edits = Edits::Accepted(Vec::new());
        }
    }
}

fn run_change<T>(
    engine: Result<&mut Engine, WriteRefusal>,
    change: impl FnOnce(&mut Edit<'_>) -> Result<T, EngineError>,
) -> Result<T, WriteError> {
    engine.map_err(WriteError::Refused)?.edit(change).map_err(WriteError::Failed)
}
