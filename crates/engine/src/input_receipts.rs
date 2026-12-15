//! Native input metadata reaches the same writer that imports the agent's source records.
use crate::{Edit, EngineError};
use catch_domain::InputReceipt;

impl Edit<'_> {
    pub fn record_input_receipt(&mut self, receipt: &InputReceipt) -> Result<bool, EngineError> {
        Ok(self.engine.store.record_input_receipt(receipt)?)
    }
}
