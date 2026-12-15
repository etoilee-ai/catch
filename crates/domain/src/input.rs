//! Evidence about an input's source, separate from its user role or its words.

use serde::{Deserialize, Serialize};

/// Interactive is a source's declaration, not proof that a person physically typed the input.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InputOrigin {
    Interactive,
    Automated,
    #[default]
    Unknown,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OriginEvidence {
    /// A canonical user record without a declaration of authorship.
    #[default]
    LegacyUserRecord,
    SourceMetadata,
    CatchReceipt,
    /// An adapter recognized a complete, source-specific injection or background protocol.
    RecognizedProtocol,
}

/// Applies to the input events of one source record. Adapters never infer it from QA wording,
/// repetition, SDK transport or the user role alone.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct InputProvenance {
    pub origin: InputOrigin,
    pub evidence: OriginEvidence,
    /// The source's identifier for this input record, when present. This does not establish a
    /// relationship with a Catch send unless the transport preserves that same identifier.
    pub source_input_id: Option<String>,
}

impl InputProvenance {
    /// Missing evidence must not silently remove an ordinary user's request.
    pub fn admits_prompt(&self) -> bool {
        self.origin != InputOrigin::Automated
    }

    pub fn is_legacy(&self) -> bool {
        *self == Self::default()
    }
}
