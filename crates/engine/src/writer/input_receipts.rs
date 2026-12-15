//! Keep acknowledgements queued through a busy store or writer recovery. No message bodies.
use super::{BackgroundWriter, ring};
use crate::Engine;
use catch_domain::{InputReceipt, WriteRefusal};
use std::sync::PoisonError;

impl BackgroundWriter {
    pub fn record_input_receipt(&self, receipt: InputReceipt) -> Result<(), WriteRefusal> {
        if self.shutdown.is_closing() {
            return Err(WriteRefusal::SyncStopped);
        }
        self.input_receipts.lock().unwrap_or_else(PoisonError::into_inner).push_back(receipt);
        ring(&self.flags.edited, &self.bell);
        Ok(())
    }

    pub(super) fn write_input_receipts(&self, engine: &mut Engine) -> bool {
        let mut wrote = false;
        loop {
            let receipt = self.input_receipts.lock().unwrap_or_else(PoisonError::into_inner).front().cloned();
            let Some(receipt) = receipt else { break };
            match engine.edit_input_receipt(&receipt) {
                Ok(changed) => wrote |= changed,
                Err(error) => {
                    tracing::warn!(error = %error, "input receipt write waits for the store");
                    if !matches!(
                        error,
                        crate::EngineError::Store(catch_store::StoreError::InvalidInputReceipt)
                    ) {
                        break;
                    }
                }
            }
            self.input_receipts.lock().unwrap_or_else(PoisonError::into_inner).pop_front();
        }
        wrote
    }

    pub(super) fn input_receipts_queued(&self) -> bool {
        !self.input_receipts.lock().unwrap_or_else(PoisonError::into_inner).is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use catch_domain::{HostEnv, InputDelivery, InputOrigin};
    use catch_store::Writer;

    #[test]
    fn queued_acknowledgements_survive_a_fenced_writer_and_keep_their_order() {
        let dir = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let host = HostEnv { home: home.path().into(), vars: Default::default() };
        let (writer, _wakes) = BackgroundWriter::new(dir.path().into(), host.clone(), Vec::new().into());
        let mut engine = Engine::new(Writer::open(dir.path()).unwrap(), Vec::new(), host);
        let mut receipt = InputReceipt {
            submission_id: "host".into(),
            agent: "test-agent".into(),
            session_id: "s".into(),
            cwd: home.path().to_string_lossy().into_owned(),
            origin: InputOrigin::Automated,
            delivery: InputDelivery::Unconfirmed,
            source_input_id: None,
        };
        writer.record_input_receipt(receipt.clone()).unwrap();
        receipt.delivery = InputDelivery::Inserted;
        receipt.source_input_id = Some("native".into());
        writer.record_input_receipt(receipt.clone()).unwrap();
        engine.restart_required = true;
        assert!(!writer.write_input_receipts(&mut engine));
        assert!(writer.input_receipts_queued());
        assert_eq!(engine.reader().input_receipt("host").unwrap(), None);
        engine.restart_required = false;
        assert!(writer.write_input_receipts(&mut engine));
        assert!(!writer.input_receipts_queued());
        assert_eq!(engine.reader().input_receipt("host").unwrap(), Some(receipt));
        assert!(!writer.write_input_receipts(&mut engine));
        writer.request_shutdown();
        drop(engine);
        dir.close().unwrap();
        home.close().unwrap();
    }
}
