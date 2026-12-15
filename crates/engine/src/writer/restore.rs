//! When the archive or settings is damaged, the thread offers what recovering it would do (ADR-0008)
//! and recovers it once the user chooses to. It recovers only after `run` dropped its writer, and
//! nothing else writes, so the one-writer rule holds (ADR-0001 §8).

use std::collections::HashSet;
use std::path::Path;
use std::sync::PoisonError;
use std::sync::atomic::Ordering;

use catch_domain::{DroppedConversation, StoreRecovery, SyncFailure, SyncStage, SyncState};
use catch_store::{Recovery, StoreError};

use super::run::{INTERVAL, Loop};
use super::{BackgroundWriter, Wakes, ring};
use crate::runtime_log::{Event, record};

/// No recovery is offered now, so there is nothing to run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("no recovery is offered")]
pub struct NoRecovery;

impl BackgroundWriter {
    /// Asks the thread to recover the damaged data as the app offered; fails when nothing is
    /// offered now. Like a retry, the recovery shows as starting before this returns.
    pub fn request_backup_recovery(&self) -> Result<(), NoRecovery> {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        if !matches!(*state, SyncState::Failed { recovery: Some(_), .. }) {
            return Err(NoRecovery);
        }
        *state = SyncState::Starting;
        ring(&self.flags.restore, &self.bell);
        Ok(())
    }
}

impl Loop<'_> {
    /// Offers what recovering `damaged` would do after `run` stopped on it, then waits for the
    /// user. True once the recovery ran, so sync starts again; false when there is nothing to offer
    /// or the app is closing.
    pub(super) fn offer_recovery(&self, damaged: &Path) -> bool {
        let data_dir = &self.writer.data_dir;
        let SyncState::Failed { reason, .. } = self.writer.state() else { return false };
        if !catch_store::backup_restores(damaged) {
            return false;
        }
        let mut offered = (reason, offer(data_dir, damaged));
        loop {
            let (reason, Some(recovery)) = &offered else { return false };
            self.set(SyncState::Failed {
                reason: reason.clone(),
                retryable: false,
                recovery: Some(shown(recovery)),
            });
            if !wait_for_choice(self.writer, self.wakes) {
                return false;
            }
            self.set(SyncState::Starting);
            self.writer.steps.begin(SyncStage::Open, None);
            match crate::recover(data_dir, damaged, recovery) {
                Ok(_) => {
                    self.writer.recovered();
                    return true;
                }
                Err(error) => {
                    // A recovery that changed since it was offered is offered again as it is now.
                    if !matches!(error, StoreError::RecoveryChanged) {
                        record(Event::RestoreFailed);
                    }
                    // Each backup failed its check; offering them again would fail the same way.
                    let next = if matches!(error, StoreError::NoBackup(_)) {
                        None
                    } else {
                        offer(data_dir, damaged)
                    };
                    if next.is_none() {
                        self.set(SyncState::failed((&error).into(), false));
                    }
                    offered = (SyncFailure::from(&error), next);
                }
            }
        }
    }
}

/// What recovering `damaged` would do. A recovery that cannot even be planned is not offered.
fn offer(data_dir: &Path, damaged: &Path) -> Option<Recovery> {
    catch_store::recovery_offer(data_dir, damaged).ok().flatten()
}

/// The offer as the app shows it: a conversation's files are dropped together, so it is named once.
fn shown(recovery: &Recovery) -> StoreRecovery {
    let mut named = HashSet::new();
    let dropped = recovery
        .dropped
        .iter()
        .filter(|file| file.session_id.as_ref().is_none_or(|session| named.insert((&file.agent, session))))
        .map(|file| DroppedConversation {
            agent: file.agent.clone(),
            title: file.first_prompt.clone(),
            path: file.path.clone(),
        })
        .collect();
    StoreRecovery { restore_at: recovery.restore.map(millis_shown), dropped }
}

#[expect(clippy::cast_precision_loss, reason = "milliseconds since 1970 are exact in a double")]
fn millis_shown(at: catch_domain::Millis) -> f64 {
    at as f64
}

/// Waits until the user asks for the recovery (true) or the app closes (false).
fn wait_for_choice(writer: &BackgroundWriter, wakes: &Wakes) -> bool {
    writer.steps.idle();
    loop {
        if writer.shutdown.is_closing() {
            return false;
        }
        if wakes.flags.restore.swap(false, Ordering::SeqCst) {
            return true;
        }
        let _ = wakes.bell.recv_timeout(INTERVAL);
    }
}

#[cfg(test)]
mod tests {
    use catch_domain::HostEnv;
    use catch_store::DroppedFile;

    use super::*;

    #[test]
    fn a_recovery_is_requested_only_while_one_is_offered_and_closing_ends_the_wait() {
        let dir = tempfile::tempdir().unwrap();
        let host = HostEnv { home: dir.path().into(), vars: Default::default() };
        let (writer, wakes) = BackgroundWriter::new(dir.path().into(), host, Vec::new().into());
        *writer.state.lock().unwrap() =
            SyncState::failed(SyncFailure::from(&StoreError::Io(std::io::Error::other("damaged"))), false);
        assert_eq!(writer.request_backup_recovery(), Err(NoRecovery));
        assert!(!wakes.flags.restore.load(Ordering::SeqCst));

        *writer.state.lock().unwrap() = SyncState::Failed {
            reason: SyncFailure::from(&StoreError::Io(std::io::Error::other("damaged"))),
            retryable: false,
            recovery: Some(StoreRecovery { restore_at: None, dropped: Vec::new() }),
        };
        writer.request_backup_recovery().unwrap();
        // A read right after the request sees the recovery starting, before the thread wakes.
        assert_eq!(writer.state(), SyncState::Starting);
        assert!(wait_for_choice(&writer, &wakes));
        writer.request_shutdown();
        assert!(!wait_for_choice(&writer, &wakes));
    }

    #[test]
    fn damage_readers_reported_before_a_recovery_does_not_fence_the_writer_after_it() {
        let dir = tempfile::tempdir().unwrap();
        let host = HostEnv { home: dir.path().into(), vars: Default::default() };
        let (writer, _wakes) = BackgroundWriter::new(dir.path().into(), host, Vec::new().into());
        let damaged = || catch_store::RecoveryRequest::Damaged { path: dir.path().join("archive.db") };
        // Opening the conversation found the damaged block while the store was fenced.
        writer.request_recovery(damaged());
        let before = writer.reports().recoveries;
        writer.recovered();
        assert_eq!(writer.reports().request, None, "the repaired data is no longer damaged");
        // A read that began before the recovery and failed after it saw the old data.
        writer.report(damaged(), before);
        assert_eq!(writer.reports().request, None);
        // A read after it reports what it finds.
        writer.request_recovery(damaged());
        assert_eq!(writer.reports().request, Some(damaged()));
        writer.recovered();
        // A read that a recovery overtook, as the diagnostics' can be, saw the data it replaced.
        drop(catch_store::Writer::open(dir.path()).unwrap());
        let path = dir.path().join("archive.db");
        let read = writer.read(|_| {
            writer.recovered();
            Err::<(), _>(crate::EngineError::Store(StoreError::Damaged { path }))
        });
        assert!(matches!(read, Err(crate::EngineError::Store(StoreError::Damaged { .. }))), "the read ran");
        assert_eq!(writer.reports().request, None);
    }

    #[test]
    fn a_conversation_whose_files_are_dropped_together_is_named_once() {
        let file = |path: &str, session: Option<&str>| DroppedFile {
            agent: "claude-code".into(),
            path: path.into(),
            session_id: session.map(Into::into),
            first_prompt: session.map(|_| "Fix the login page".into()),
        };
        let recovery = Recovery {
            restore: Some(2),
            dropped: vec![
                file("/s.jsonl", Some("s")),
                file("/s/agent-1.jsonl", Some("s")),
                file("/t.jsonl", None),
            ],
        };
        let shown = shown(&recovery);
        assert_eq!(shown.restore_at, Some(2.0));
        let paths: Vec<_> = shown.dropped.iter().map(|conversation| conversation.path.as_str()).collect();
        assert_eq!(paths, ["/s.jsonl", "/t.jsonl"]);
    }
}
