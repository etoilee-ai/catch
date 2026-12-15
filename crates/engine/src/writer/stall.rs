//! A timer beside the writer's thread tells when one step of the writer runs for long: the thread
//! cannot say so itself while that step blocks it, as a read from a drive that no longer answers
//! does. It only reports; the step goes on, and ends whenever the system lets it.

use std::sync::Arc;
use std::sync::mpsc::{Receiver, RecvTimeoutError};

use catch_domain::{Changes, SyncStall};

use super::{BackgroundWriter, Shell};
use crate::runtime_log::{Details, Event, record_with};
use crate::steps::TICK;

impl BackgroundWriter {
    /// The step sync has been stuck on for long, if it is, for the app to say so.
    pub fn stall(&self) -> Option<SyncStall> {
        self.steps.stall(self.edits_queued())
    }
}

/// Ticks until the writer's thread, which holds the other end of `alive`, has ended.
pub(super) fn start(writer: Arc<BackgroundWriter>, shell: Arc<dyn Shell>, alive: Receiver<()>) {
    std::thread::spawn(move || {
        let mut shown = None;
        while matches!(alive.recv_timeout(TICK), Err(RecvTimeoutError::Timeout)) {
            shown = tick(&writer, &*shell, shown.as_ref());
        }
    });
}

/// Counts a tick of the timer: records the step that has just run long enough to be stuck, once,
/// and tells the app when what it shows of the stall changed, `shown` being what it was told
/// last. Returns what the app shows now.
pub(super) fn tick(
    writer: &BackgroundWriter,
    shell: &dyn Shell,
    shown: Option<&SyncStall>,
) -> Option<SyncStall> {
    if let Some(stalled) = writer.steps.tick() {
        record_with(Event::SyncStalled, &Details::stalled(stalled.stage, stalled.agent.as_deref()));
    }
    let stall = writer.stall();
    if stall.as_ref() != shown {
        shell.changed(Changes::SYNC);
    }
    stall
}
