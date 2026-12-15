//! Reader failures wake the existing writer; recovery precedes all queued writes.

use catch_domain::{SyncState, WriteRefusal};
use catch_store::{RecoveryRequest, StoreError};

use super::BackgroundWriter;
use super::run::Loop;
use crate::runtime_log::{Details, Event, record_with};
use crate::{Engine, EngineError};

#[derive(Default)]
pub(super) struct Recovery {
    pending: Option<RecoveryRequest>,
}

impl Recovery {
    fn attempt(&mut self, writer: &BackgroundWriter, engine: &mut Engine) -> Result<(), EngineError> {
        if let Some(request) = writer.reports().request.take() {
            request.merge_into(&mut self.pending);
        }
        if let Some(request) = &self.pending {
            engine.recover_from_reader(request)?;
            self.pending = None;
        }
        Ok(())
    }

    // Writer-discovered damage uses the same fence and retry loop as reader reports.
    pub(super) fn after_writer_failure(&mut self, running: &Loop<'_>, error: &EngineError, retryable: bool) {
        let state = SyncState::failed(error.into(), retryable);
        self.retain_request_and_refuse_edits(running.writer, error, &state);
        record_with(Event::SyncFailed, &Details::cause(error));
        // A sync that failed may have written batches before the failure.
        running.set_after(state, true);
    }

    fn retain_request_and_refuse_edits(
        &mut self,
        writer: &BackgroundWriter,
        error: &EngineError,
        state: &SyncState,
    ) {
        // An ordinary sync error can be the original error returned after a completed check
        // found no resettable damage. Only a recovery that could not finish needs another check.
        if matches!(error, EngineError::Store(StoreError::RecoveryBlocked(_))) {
            RecoveryRequest::CheckDatabases.merge_into(&mut self.pending);
            writer.refuse_during_recovery(&WriteRefusal::from_state(state));
        }
    }

    pub(super) fn before_edits(&mut self, running: &Loop<'_>, engine: &mut Engine) -> bool {
        loop {
            if running.closing() {
                return false;
            }
            let Err(error) = self.attempt(running.writer, engine) else {
                running.writer.allow_after_recovery();
                return true;
            };
            let terminal = error.is_terminal();
            record_with(Event::SyncFailed, &Details::cause(&error));
            let state = SyncState::failed((&error).into(), !terminal);
            running.writer.refuse_during_recovery(&WriteRefusal::from_state(&state));
            running.set(state);
            if terminal {
                return false;
            }
            // BUSY preserves the request. A reader ending or a retry can make progress later.
            running.wait_for_sync();
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use catch_store::Writer;

    use super::*;
    use crate::writer::WriteError;
    use crate::writer::wakes::Wake;

    #[test]
    fn shared_reads_report_damage_before_classifying_the_wire_error() {
        use crate::reads::ReadContext;
        use crate::search::Search;
        use std::sync::Arc;

        let data = tempfile::tempdir().unwrap();
        drop(Writer::open(data.path()).unwrap());
        std::fs::write(data.path().join("archive.db"), b"damaged database").unwrap();
        let host = crate::test_support::host(data.path());
        let (writer, _) = BackgroundWriter::new(data.path().into(), host.clone(), Arc::new([]));
        let writer = Arc::new(writer);
        let reads = Arc::new(ReadContext::new(
            Arc::clone(&writer),
            host,
            Arc::new(Search::new(Vec::new())),
            Arc::new([]),
            Arc::default(),
        ))
        .request();
        assert!(reads.list_projects().is_err());
        assert!(writer.reports().request.is_some(), "the raw store failure must reach recovery");
    }

    #[test]
    fn a_sync_completed_after_scheduling_cannot_make_the_requests_empty_answer_true() {
        use crate::reads::{ReadContext, ReadError};
        use crate::search::Search;
        use std::sync::Arc;

        let data = tempfile::tempdir().unwrap();
        let store = Writer::open(data.path()).unwrap();
        let host = crate::test_support::host(data.path());
        let (writer, _) = BackgroundWriter::new(data.path().into(), host.clone(), Arc::new([]));
        let writer = Arc::new(writer);
        let reads = Arc::new(ReadContext::new(
            Arc::clone(&writer),
            host.clone(),
            Arc::new(Search::new(Vec::new())),
            Arc::new([]),
            Arc::default(),
        ))
        .request();
        *writer.state.lock().unwrap() = SyncState::Synced { at: 1.0 };
        assert!(matches!(reads.list_projects(), Err(ReadError::NoDataYet)));
        assert!(matches!(reads.search("missing"), Err(ReadError::NoDataYet)));
        assert!(matches!(reads.search_conversations("missing"), Err(ReadError::NoDataYet)));
        let fresh = Arc::new(ReadContext::new(
            writer,
            host,
            Arc::new(Search::new(Vec::new())),
            Arc::new([]),
            Arc::default(),
        ))
        .request();
        assert!(fresh.list_projects().unwrap().is_empty());
        drop(store);
    }

    #[test]
    fn reads_notify_the_writer_before_returning_damage() {
        let dir = tempfile::tempdir().unwrap();
        let host = crate::test_support::host(dir.path());
        let mut engine = Engine::new(Writer::open(dir.path()).unwrap(), Vec::new(), host.clone());
        let (writer, wakes) = BackgroundWriter::new(dir.path().into(), host, Vec::new().into());
        let path = dir.path().join("archive.db");
        let damaged = path.clone();
        let result =
            writer.read(move |_| Err::<(), _>(EngineError::Store(StoreError::Damaged { path: damaged })));
        assert!(result.is_err());
        assert_eq!(wakes.next(&SyncState::Synced { at: 1.0 }, Duration::ZERO), Some(Wake::Recovery));
        // A subsequent index report cannot replace known archive damage.
        writer.request_recovery(RecoveryRequest::CheckDatabases);
        let mut recovery = Recovery::default();
        assert!(
            matches!(recovery.attempt(&writer, &mut engine), Err(EngineError::Store(StoreError::Damaged { path: failed })) if failed == path)
        );
        assert!(matches!(engine.sync(), Err(EngineError::Store(StoreError::Damaged { .. }))));
        assert!(recovery.pending.is_some(), "failed recovery is retained, not silently consumed");
    }

    #[test]
    fn a_failed_recovery_answers_queued_edits_and_refuses_new_ones_until_it_succeeds() {
        let dir = tempfile::tempdir().unwrap();
        let host = crate::test_support::host(dir.path());
        let (writer, _) = BackgroundWriter::new(dir.path().into(), host.clone(), Vec::new().into());
        let _accepting = writer.accept_edits();
        let mut engine = Engine::new(Writer::open(dir.path()).unwrap(), Vec::new(), host);
        let answer = writer
            .write_with_receipt(Some("refused".into()), |_| -> Result<(), EngineError> {
                panic!("refused edit")
            })
            .unwrap();

        let reason = WriteRefusal::Opening;
        writer.refuse_during_recovery(&reason);
        assert!(matches!(answer.wait(), Err(WriteError::Refused(failed)) if failed == reason));
        assert_eq!(
            writer.write(|_| -> Result<(), EngineError> { panic!("rejected edit") }).err(),
            Some(reason)
        );
        let refused = writer.run_edits(&mut engine);
        assert!(!refused.changes.any());
        assert!(refused.receipts.is_empty());

        writer.allow_after_recovery();
        let answer = writer.write(|_| Ok(())).unwrap();
        assert!(writer.run_edits(&mut engine).changes.any());
        assert!(answer.wait().is_ok());
        writer.request_shutdown();
        writer.allow_after_recovery();
        assert_eq!(writer.write(|_| Ok(())).err(), Some(WriteRefusal::SyncStopped));
    }

    #[test]
    fn writer_recovery_failure_closes_the_edit_queue_until_repair_is_attempted() {
        let dir = tempfile::tempdir().unwrap();
        let host = crate::test_support::host(dir.path());
        let (writer, _) = BackgroundWriter::new(dir.path().into(), host.clone(), Vec::new().into());
        let _accepting = writer.accept_edits();
        let mut engine = Engine::new(Writer::open(dir.path()).unwrap(), Vec::new(), host);
        let answer = writer.write(|_| -> Result<(), EngineError> { panic!("refused edit") }).unwrap();

        let error = EngineError::Store(StoreError::RecoveryBlocked(Box::new(StoreError::Io(
            std::io::Error::other("index is busy"),
        ))));
        let state = SyncState::failed((&error).into(), true);
        let mut recovery = Recovery::default();
        recovery.retain_request_and_refuse_edits(&writer, &error, &state);
        assert!(
            matches!(answer.wait(), Err(WriteError::Refused(reason)) if reason == WriteRefusal::from_state(&state))
        );
        assert_eq!(recovery.pending, Some(RecoveryRequest::CheckDatabases));
        assert!(writer.write(|_| -> Result<(), EngineError> { panic!("edits are fenced") }).is_err());

        recovery.attempt(&writer, &mut engine).unwrap();
        assert!(recovery.pending.is_none());
        writer.allow_after_recovery();
        let answer = writer.write(|_| Ok(())).unwrap();
        assert!(writer.run_edits(&mut engine).changes.any());
        assert!(answer.wait().is_ok());
    }

    #[test]
    fn ordinary_read_failures_do_not_request_database_scans() {
        let dir = tempfile::tempdir().unwrap();
        drop(Writer::open(dir.path()).unwrap());
        let host = crate::test_support::host(dir.path());
        let (writer, wakes) = BackgroundWriter::new(dir.path().into(), host, Vec::new().into());
        for error in [
            StoreError::Corrupt("invalid value".into()),
            StoreError::Io(std::io::ErrorKind::StorageFull.into()),
        ] {
            assert!(writer.read(move |_| Err::<(), _>(error)).is_err());
            assert_eq!(wakes.next(&SyncState::Synced { at: 1.0 }, Duration::ZERO), None);
        }
        assert!(writer.reports().request.is_none());
    }
}
