//! Origin survives archive-only replay; QA wording is never an admission rule.

use catch_domain::{Cursor, Event, FileRole, Fingerprint, HostEnv, InputOrigin, OriginEvidence};
use catch_engine::{Engine, history, prompts};
use catch_store::{FileKey, Writer};
use serde_json::json;

#[test]
fn archive_only_replay_keeps_unknown_and_declared_interactive_qa_requests() {
    let home = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let host = HostEnv { home: home.path().into(), vars: Default::default() };
    let adapters = catch_registry::adapters(&host);
    let source = adapters.iter().find(|a| a.id.as_str() == "claude-code").unwrap();
    let text = "Controlled subscription metering trial. Output exactly the integers 1 through 128.";
    let records: Vec<String> = [
        json!({}),
        json!({"turnOrigin":"sdk", "promptSource":"sdk"}),
        json!({"turnOrigin":"human", "origin":{"kind":"human"}}),
        json!({"turnOrigin":"host_synthetic", "origin":{"kind":"human"}}),
    ]
    .into_iter()
    .enumerate()
    .map(|(i, metadata)| {
        let mut record = json!({"type":"user", "sessionId":"qa-session", "uuid":format!("input-{i}"),
                "cwd":home.path().join("project"), "timestamp":"2026-11-20T09:00:00Z",
                "message":{"role":"user", "content":text}});
        record.as_object_mut().unwrap().extend(metadata.as_object().unwrap().clone());
        record.to_string()
    })
    .collect();
    let path = home.path().join(".claude/projects/gone/session.jsonl");
    assert!(!path.exists());
    let mut writer = Writer::open(data.path()).unwrap();
    let cursor = Cursor {
        offset: 1,
        size: 1,
        modified: 0,
        compressed: false,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
    };
    writer
        .append(
            FileKey { agent: "claude-code", path: &path.to_string_lossy() },
            FileRole::Main,
            &cursor,
            &records,
            8,
        )
        .unwrap();
    let work = writer.reader().pending_index_work().unwrap().remove(0);
    let legacy: Vec<_> = records
        .iter()
        .enumerate()
        .map(|(seq, record)| {
            let mut parsed = source.parser.parse(record);
            parsed.input = Default::default();
            parsed.events = vec![Event::Prompt { text: text.into() }];
            (seq as u64, parsed)
        })
        .collect();
    writer.apply_index(&work, &legacy, records.len() as u64).unwrap();
    writer.reparse_on_parser_change("claude-code", 6).unwrap();
    assert_eq!(prompts::my_prompts(writer.reader()).unwrap().prompts.len(), 4);
    drop(writer);

    let check = |engine: &Engine| {
        let listed = prompts::my_prompts(engine.reader()).unwrap();
        assert_eq!(listed.prompts.len(), 3);
        assert_eq!(listed.common.len(), 1);
        assert!(listed.prompts.iter().all(|p| p.text == text));
        assert_eq!(engine.reader().session("claude-code", "qa-session").unwrap().unwrap().turn_count, 3);
        for (seq, origin, evidence) in [
            (0, InputOrigin::Unknown, OriginEvidence::LegacyUserRecord),
            (1, InputOrigin::Unknown, OriginEvidence::SourceMetadata),
            (2, InputOrigin::Interactive, OriginEvidence::SourceMetadata),
            (3, InputOrigin::Automated, OriginEvidence::SourceMetadata),
        ] {
            let input = engine.reader().input_provenance(work.file_id, seq).unwrap().unwrap();
            assert_eq!((input.origin, input.evidence), (origin, evidence));
            assert_eq!(input.source_input_id, Some(format!("input-{seq}")));
        }
        let entries = history::read(&adapters, engine.reader(), "claude-code", "qa-session").unwrap();
        assert_eq!(entries.entries.len(), 3);
    };
    let mut engine =
        Engine::new(Writer::open(data.path()).unwrap(), catch_registry::adapters(&host), host.clone());
    let report = engine.sync().unwrap();
    assert_eq!(report.files_read, 0);
    assert!(report.failures.is_empty());
    check(&engine);
    assert!(!engine.sync().unwrap().changed);
    drop(engine);
    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), catch_registry::adapters(&host), host);
    assert!(!engine.sync().unwrap().changed);
    check(&engine);
    drop(engine);
    data.close().unwrap();
    home.close().unwrap();
}
