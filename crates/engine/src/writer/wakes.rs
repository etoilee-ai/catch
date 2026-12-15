//! What wakes the writer's thread between its periodic syncs.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, SyncSender};
use std::time::Duration;

use catch_domain::SyncState;

/// What starts a sync between the periodic ones.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Wake {
    Recovery,
    Extracted,
    /// The user asked to try again; the UI shows the sync starting.
    Retry,
    /// The agents' files changed, or a working directory answered after grouping gave up on it;
    /// the sync changes nothing the UI shows unless it imports more than one batch, which shows
    /// its progress like any import (ADR-0005 §1).
    Changed,
    /// The user made a change; it is written before the sync.
    Edited,
}

/// The kinds of wake that came in since the thread last looked. Each is a flag of its own, so one
/// never pushes the other out; the bell only wakes the thread, and is rung after the flag is set,
/// so neither the retry request nor the watcher ever waits on the writer.
#[derive(Default)]
pub(super) struct WakeFlags {
    pub(super) clear_quarantine: AtomicBool,
    pub(super) stop: AtomicBool,
    /// The user chose to replace damaged data with the backup they were offered (ADR-0008).
    pub(super) restore: AtomicBool,
    pub(super) recovery: AtomicBool,
    pub(super) retry: AtomicBool,
    pub(super) rescan: AtomicBool,
    pub(super) changed: AtomicBool,
    pub(super) edited: AtomicBool,
    pub(super) extracted: AtomicBool,
}

/// The thread's side of the wakes.
pub struct Wakes {
    pub(super) flags: Arc<WakeFlags>,
    pub(super) bell: Receiver<()>,
}

impl Wakes {
    /// What starts the attempt after one whose result is `last`; `None` when `interval` passed
    /// first. A change that came in while that attempt ran still counts, as the attempt may have
    /// read the file before it. So does a retry while the problem remains, since the user may have
    /// fixed it after the attempt looked; once the attempt recovered, a retry has nothing to do.
    pub(super) fn next(&self, last: &SyncState, interval: Duration) -> Option<Wake> {
        let _ = self.bell.try_recv();
        // After an attempt only a retry the user asked for shows as starting.
        let retry_counts = last.can_retry() || matches!(last, SyncState::Starting);
        if let Some(wake) = self.take(retry_counts) {
            return Some(wake);
        }
        if self.flags.stop.load(Ordering::SeqCst) {
            return None;
        }
        self.bell.recv_timeout(interval).ok()?;
        // Asked for after `last` was published, so a retry answers the state the user saw.
        self.take(true)
    }

    fn take(&self, retry_counts: bool) -> Option<Wake> {
        if self.flags.recovery.swap(false, Ordering::SeqCst) {
            return Some(Wake::Recovery);
        }
        let changed = self.flags.changed.swap(false, Ordering::SeqCst);
        let edited = self.flags.edited.swap(false, Ordering::SeqCst);
        let retry = self.flags.retry.swap(false, Ordering::SeqCst) && retry_counts;
        if self.flags.rescan.swap(false, Ordering::SeqCst) || retry {
            Some(Wake::Retry)
        } else if edited {
            Some(Wake::Edited)
        } else if changed {
            Some(Wake::Changed)
        } else if self.flags.extracted.swap(false, Ordering::SeqCst) {
            Some(Wake::Extracted)
        } else {
            None
        }
    }
}

pub(super) fn ring(flag: &AtomicBool, bell: &SyncSender<()>) {
    flag.store(true, Ordering::SeqCst);
    // A full bell is already ringing; the flag is what counts.
    let _ = bell.try_send(());
}
