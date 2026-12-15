//! A panic in the writer's thread outside the adapters, which quarantine guards, unwinds out of
//! `run`, dropping its engine and its writer with the lock they held, its watcher and whatever the
//! engine kept. The thread starts the writer again, a few times and waiting longer each time; when
//! panics keep coming it stops until the user retries.

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use catch_domain::{SyncFailure, SyncState, WriteRefusal};

use super::edits::Edits;
use super::run::{INTERVAL, Loop};
use super::wakes::Wake;
use crate::runtime_log::{Event, record};

/// Restarts after a panic before the writer waits for the user. A panic from a passing condition
/// clears at the first; one that data causes in grouping, indexing or cleanup comes back at each,
/// and more attempts would only repeat it.
pub(super) const RESTARTS: u32 = 3;

/// The wait before the first restart. Each later one waits four times longer (1 s, 4 s, 16 s), so a
/// panic that comes back at once does not spin, and the last restart still comes within half a
/// minute, the interval of the periodic sync.
pub(super) const RESTART_BACKOFF: Duration = Duration::from_secs(1);

/// How long a run that finished a sync must keep going before its panic starts the count again. A
/// panic that data causes can come after the first sync of each run, at the next periodic sync or
/// while indexing, and would otherwise restart the writer every half minute without ever pausing.
pub(super) const RESTART_STABLE: Duration = Duration::from_secs(5 * 60);

impl Loop<'_> {
    /// Runs the writer until the app closes or damage stops it, starting it again after a panic.
    /// Returns once no run holds the store.
    pub(super) fn supervise(&self) {
        let mut restarts = 0;
        loop {
            let began = Instant::now();
            let ran = catch_unwind(AssertUnwindSafe(|| {
                while let Some(damaged) = self.run()
                    && self.offer_recovery(&damaged)
                {}
            }));
            if ran.is_ok() || self.closing() {
                return;
            }
            // The run that panicked is on no step any more, so waiting to start again, or for the
            // user's retry, is not a step that runs long.
            self.writer.steps.idle();
            // A sync finished since the last panic and the run kept going a while, so the writer
            // got past what panicked then: this panic starts the count again.
            if self.writer.synced_since_panic.swap(false, Ordering::SeqCst)
                && began.elapsed() >= self.writer.restart_stable
            {
                restarts = 0;
            }
            let start_again = if restarts < RESTARTS {
                record(Event::WriterRestarted);
                // Refused for the state the restart shows, waiting for `catch sync` included.
                self.writer.refuse_until_restarted(Edits::Refused);
                self.set(SyncState::Starting);
                let delay = self.writer.restart_backoff * 4u32.pow(restarts);
                restarts += 1;
                self.pause(delay)
            } else {
                record(Event::WriterStopped);
                self.writer.refuse_until_restarted(Edits::Recovering(WriteRefusal::SyncPaused));
                self.set(SyncState::Failed { reason: SyncFailure::Stopped, retryable: true, recovery: None });
                restarts = 0;
                self.wait_for_retry()
            };
            if !start_again {
                return;
            }
        }
    }

    /// Waits `delay`, or less when the app begins to close; returns whether to start again.
    fn pause(&self, delay: Duration) -> bool {
        let deadline = Instant::now() + delay;
        while !self.closing() {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return true;
            }
            // Closing rings the bell. Other wakes keep their flags for the writer that starts.
            let _ = self.wakes.bell.recv_timeout(left);
        }
        false
    }

    /// Waits for the user to retry; returns false when the app closes first.
    fn wait_for_retry(&self) -> bool {
        while !self.closing() {
            if self.wakes.next(&self.writer.state(), INTERVAL) == Some(Wake::Retry) {
                return true;
            }
        }
        false
    }
}
