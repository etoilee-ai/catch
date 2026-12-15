//! A transient submission carries its text; its durable receipt never does.
use crate::state::Live;
use catch_domain::{InputDelivery, InputOrigin, InputReceipt};

#[derive(Debug)]
pub(super) struct Submission {
    pub id: String,
    pub text: String,
    pub origin: InputOrigin,
}

impl Submission {
    pub fn new(text: String, origin: InputOrigin) -> Self {
        Self { id: uuid::Uuid::new_v4().to_string(), text, origin }
    }

    pub fn receipt(&self, live: &Live, delivery: InputDelivery, native: Option<String>) {
        let receipt = {
            let s = live.lock();
            let Some(session_id) = s.view.session_id.clone() else { return };
            InputReceipt {
                submission_id: self.id.clone(),
                agent: s.view.agent.clone(),
                session_id,
                cwd: s.view.cwd.clone(),
                origin: self.origin,
                delivery,
                source_input_id: native,
            }
        };
        (live.inputs)(receipt);
    }
}
