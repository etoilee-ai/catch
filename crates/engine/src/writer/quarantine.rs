//! Keep explicit retry intent separate from the wake, which startup/recovery may consume.

use std::sync::atomic::Ordering;

use super::BackgroundWriter;
use crate::{Engine, EngineError};

pub(super) fn retry_requested(writer: &BackgroundWriter, engine: &mut Engine) -> Result<(), EngineError> {
    if writer.flags.clear_quarantine.swap(false, Ordering::SeqCst)
        && let Err(error) = engine.retry_quarantined_files()
    {
        writer.flags.clear_quarantine.store(true, Ordering::SeqCst);
        return Err(error);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use catch_domain::{HostEnv, SyncState};
    use catch_store::{FileKey, QuarantineReason, QuarantineStage, Writer};

    use super::*;
    use crate::writer::wakes::Wake;

    #[test]
    fn only_explicit_retry_clears_quarantine_even_when_its_wake_was_consumed() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Writer::open(dir.path()).unwrap();
        let key = FileKey { agent: "test", path: "/bad" };
        store.quarantine_file(key, QuarantineStage::Source, "1", QuarantineReason::ReaderPanic).unwrap();
        let host = HostEnv { home: dir.path().into(), vars: Default::default() };
        let mut engine = Engine::new(store, Vec::new(), host.clone());
        let (writer, wakes) = BackgroundWriter::new(dir.path().into(), host, Vec::new().into());
        writer.on_change()();
        assert_eq!(wakes.next(&SyncState::Synced { at: 1.0 }, Duration::ZERO), Some(Wake::Changed));
        retry_requested(&writer, &mut engine).unwrap();
        assert!(engine.reader().file_quarantine(key, QuarantineStage::Source).unwrap().is_some());
        writer.request_rescan();
        assert_eq!(wakes.next(&SyncState::Synced { at: 1.0 }, Duration::ZERO), Some(Wake::Retry));
        retry_requested(&writer, &mut engine).unwrap();
        assert!(engine.reader().file_quarantine(key, QuarantineStage::Source).unwrap().is_none());
        *writer.state.lock().unwrap() = SyncState::SyncedWithErrors {
            at: 1.0,
            unread: catch_domain::Unread {
                path: "/s.jsonl".into(),
                agent: "codex".into(),
                agents: vec!["codex".into()],
                problem: catch_domain::ReadProblem::Isolated {
                    reason: catch_domain::QuarantineReason::ReaderPanic,
                },
                count: 1,
                quarantined: true,
                retried: false,
            },
        };
        writer.request_retry();
        assert!(writer.flags.clear_quarantine.load(Ordering::SeqCst));
    }
}
