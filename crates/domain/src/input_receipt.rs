//! Durable metadata about a host send. Message bodies remain in the agent's transcript.
use serde::{Deserialize, Serialize};

use crate::InputOrigin;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InputDelivery {
    /// The send may not have reached the agent, or its acknowledgement was lost/unsupported.
    Unconfirmed,
    Inserted,
    Rejected,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InputReceipt {
    pub submission_id: String,
    pub agent: String,
    pub session_id: String,
    pub cwd: String,
    pub origin: InputOrigin,
    pub delivery: InputDelivery,
    /// Present only for a confirmed native input ID under the adapter's verified contract.
    pub source_input_id: Option<String>,
}
