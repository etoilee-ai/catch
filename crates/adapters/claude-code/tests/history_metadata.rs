use std::path::PathBuf;

use catch_domain::HostEnv;
use serde_json::Value;

#[test]
fn pr_links_and_history_deltas_are_preserved_without_index_or_chat_events() {
    let home = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/claude-code/2.1.330");
    let adapter = catch_adapter_claude_code::adapter(&HostEnv {
        home: PathBuf::from("/nonexistent"),
        vars: [("CLAUDE_CONFIG_DIR".into(), home.as_os_str().to_owned())].into(),
    });
    let file = adapter
        .reader
        .discover()
        .files
        .into_iter()
        .find(|file| file.path.ends_with("history-metadata.jsonl"))
        .unwrap();
    let raw = std::fs::read_to_string(&file.path).unwrap();
    let batch = adapter.reader.read(&file, None).unwrap().unwrap();
    assert_eq!(batch.records.len(), 4);
    for (original, archived) in raw.lines().zip(&batch.records) {
        catch_source::archive_contract::assert_archive_structure(
            &serde_json::from_str::<Value>(original).unwrap(),
            &serde_json::from_str::<Value>(archived).unwrap(),
        );
        for record in [original, archived.as_str()] {
            assert!(adapter.parser.parse(record).events.is_empty(), "{record}");
            assert!(adapter.parser.history(record, "metadata").is_empty());
        }
    }
}
