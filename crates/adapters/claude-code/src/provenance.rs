//! Source declarations are evidence about origin, not proof of physical human authorship.

use catch_domain::{Event, InputOrigin, InputProvenance, OriginEvidence};
use serde_json::{Map, Value};

pub(super) fn for_record(record: &Map<String, Value>, events: &[Event]) -> InputProvenance {
    if events.iter().any(|event| matches!(event, Event::Prompt { .. } | Event::ImagePrompt)) {
        if record.get("type").and_then(Value::as_str) == Some("attachment") {
            return queued(&record["attachment"]);
        }
        return input(record);
    }
    // A stripped helper body cannot establish its complete protocol again. Its existing
    // exclusion stays with the adapter; do not persist an attribution it cannot replay.
    if record.get("type").and_then(Value::as_str) == Some("user")
        && !crate::user_text::by_user(record)
        && !crate::background_tasks::is_task(record)
    {
        return input(record);
    }
    InputProvenance::default()
}

fn input(record: &Map<String, Value>) -> InputProvenance {
    let field = |key: &str| record.get(key).and_then(Value::as_str);
    let human = record.get("origin").and_then(|o| o.get("kind")).and_then(Value::as_str) == Some("human")
        || field("turnOrigin") == Some("human");
    let (origin, evidence) = if !crate::user_text::by_user(record) {
        (InputOrigin::Automated, OriginEvidence::SourceMetadata)
    } else if human {
        (InputOrigin::Interactive, OriginEvidence::SourceMetadata)
    } else if field("turnOrigin").is_some() || field("promptSource").is_some() {
        // SDK is a transport; both a person's request and a helper task can use it.
        (InputOrigin::Unknown, OriginEvidence::SourceMetadata)
    } else {
        (InputOrigin::Unknown, OriginEvidence::LegacyUserRecord)
    };
    InputProvenance {
        origin,
        evidence,
        source_input_id: field("uuid").filter(|id| !id.is_empty()).map(str::to_owned),
    }
}

fn queued(attachment: &Value) -> InputProvenance {
    InputProvenance {
        origin: InputOrigin::Interactive,
        evidence: OriginEvidence::SourceMetadata,
        source_input_id: attachment["source_uuid"].as_str().filter(|id| !id.is_empty()).map(str::to_owned),
    }
}
