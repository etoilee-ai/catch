use catch_adapter_claude_code::{archive_record, parse_record};
use catch_domain::{InputOrigin, OriginEvidence};
use serde_json::json;

#[test]
fn origin_is_declared_by_metadata_never_by_qa_words_or_sdk_transport() {
    let body = "Controlled subscription metering trial. Output exactly the integers 1 through 128.";
    let baseline = json!({"type":"user", "uuid":"input-1", "sessionId":"session-1",
        "message":{"role":"user", "content":body}});
    for (metadata, origin, evidence) in [
        (json!({}), InputOrigin::Unknown, OriginEvidence::LegacyUserRecord),
        (
            json!({"entrypoint":"sdk-cli", "turnOrigin":"sdk", "promptSource":"sdk"}),
            InputOrigin::Unknown,
            OriginEvidence::SourceMetadata,
        ),
        (
            json!({"origin":{"kind":"human"}, "turnOrigin":"human"}),
            InputOrigin::Interactive,
            OriginEvidence::SourceMetadata,
        ),
        (
            json!({"origin":{"kind":"human"}, "turnOrigin":"host_synthetic"}),
            InputOrigin::Automated,
            OriginEvidence::SourceMetadata,
        ),
        (
            json!({"isMeta":true, "turnOrigin":"human"}),
            InputOrigin::Automated,
            OriginEvidence::SourceMetadata,
        ),
    ] {
        let mut value = baseline.clone();
        value.as_object_mut().unwrap().extend(metadata.as_object().unwrap().clone());
        let raw = value.to_string();
        let parsed = parse_record(&raw);
        assert_eq!(parsed.input.origin, origin);
        assert_eq!(parsed.input.evidence, evidence);
        assert_eq!(parsed.input.source_input_id.as_deref(), Some("input-1"));
        assert_eq!(parse_record(&archive_record(&raw)), parsed);
        assert_eq!(!parsed.events.is_empty(), origin != InputOrigin::Automated);
    }
}

#[test]
fn queued_input_uses_its_declared_origin_and_retained_native_identifier() {
    let raw = json!({"type":"attachment", "uuid":"wrapper", "attachment":{
        "type":"queued_command", "origin":{"kind":"human"}, "source_uuid":"original-input",
        "prompt":"Check the output"}})
    .to_string();
    let parsed = parse_record(&raw);
    assert_eq!(parsed.input.origin, InputOrigin::Interactive);
    assert_eq!(parsed.input.source_input_id.as_deref(), Some("original-input"));
    assert_eq!(parse_record(&archive_record(&raw)), parsed);
}
