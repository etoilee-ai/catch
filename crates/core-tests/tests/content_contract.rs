//! Real source records and their archive fallback share the declared content contract.

use std::path::{Path, PathBuf};

use catch_domain::{ChatEntry, HostEnv};
use catch_engine::{Engine, history};
use catch_source::SourceAdapter;
use catch_store::Writer;
use serde_json::{Value, json};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

const CONTRACT: &str = "docs/conversation-content.md";

#[test]
fn real_session_history_and_archive_follow_the_content_contract() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/conversation-content");
    let manifest = read_json(&root.join("manifest.json"));
    assert_eq!(manifest["schemaVersion"], 1);
    for case in manifest["historyCases"].as_array().expect(CONTRACT) {
        check_history(&root, case);
    }
}

#[test]
fn native_pairs_preserve_declared_shared_messages_tools_and_bodies() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/conversation-content");
    let manifest = read_json(&root.join("manifest.json"));
    let pairs = manifest["pairs"].as_array().expect(CONTRACT);
    assert!(!pairs.is_empty(), "real paired coverage must not disappear ({CONTRACT})");
    for pair in pairs {
        let source = manifest["historyCases"]
            .as_array()
            .expect(CONTRACT)
            .iter()
            .find(|case| case["provenance"]["pair"] == pair["id"])
            .expect(CONTRACT);
        let replay = manifest["replayCases"]
            .as_array()
            .expect(CONTRACT)
            .iter()
            .find(|case| case["provenance"]["pair"] == pair["id"])
            .expect(CONTRACT);
        assert_eq!(source["expected"], pair["expected"]);
        assert_eq!(replay["expected"], pair["expected"]);
        assert_eq!(source["agent"], replay["agent"]);
        assert_eq!(source["sessionId"], replay["sessionId"]);
        let expected = read_json(&root.join(pair["expected"].as_str().expect(CONTRACT)));
        for mapping in pair["equalEntries"].as_array().expect(CONTRACT) {
            let source = &expected["source"][mapping["source"].as_u64().expect(CONTRACT) as usize];
            let live = &expected["rows"][mapping["live"].as_u64().expect(CONTRACT) as usize];
            for field in mapping["fields"].as_array().expect(CONTRACT) {
                let pointer = field.as_str().expect(CONTRACT);
                assert_eq!(
                    source.pointer(pointer).expect(CONTRACT),
                    live.pointer(pointer).expect(CONTRACT),
                    "{}: declared shared field {pointer} differs ({CONTRACT})",
                    pair["id"]
                );
            }
        }
        for mapping in pair["sharedBodies"].as_array().expect(CONTRACT) {
            let body = mapping["body"].as_str().expect(CONTRACT);
            assert!(!body.is_empty(), "shared-body evidence must be nonempty");
            for (channel, key) in [("source", "source"), ("rows", "live")] {
                let row = &expected[channel][mapping[key].as_u64().expect(CONTRACT) as usize];
                assert!(
                    row["copy_text"].as_str().expect(CONTRACT).contains(body),
                    "{}: {channel} lost the declared body ({CONTRACT})",
                    pair["id"]
                );
            }
        }
        assert!(
            !pair["differences"].as_array().expect(CONTRACT).is_empty(),
            "source-specific differences must be explicit ({CONTRACT})"
        );
    }
}

fn check_history(root: &Path, case: &Value) {
    let home = tempfile::tempdir().expect(CONTRACT);
    let data = tempfile::tempdir().expect(CONTRACT);
    let source = copy_source(root, case, home.path());
    let host = HostEnv {
        home: home.path().to_owned(),
        vars: [
            ("CLAUDE_CONFIG_DIR".into(), home.path().join("claude").into_os_string()),
            ("CODEX_HOME".into(), home.path().join("codex").into_os_string()),
        ]
        .into(),
    };
    let adapters = catch_registry::adapters(&host);
    let mut engine =
        Engine::new(Writer::open(data.path()).expect(CONTRACT), catch_registry::adapters(&host), host);
    let report = engine.sync().expect(CONTRACT);
    assert!(report.failures.is_empty(), "{}: {:?} ({CONTRACT})", case["id"], report.failures);
    let agent = case["agent"].as_str().expect(CONTRACT);
    let session = case["sessionId"].as_str().expect(CONTRACT);
    let original = history_rows(&adapters, engine.reader(), agent, session, true);
    std::fs::remove_file(source).expect(CONTRACT);
    let archived = history_rows(&adapters, engine.reader(), agent, session, false);
    let timestamps = source_timestamps(root, case);
    for (channel, rows) in [("original", &original), ("archive", &archived)] {
        let actual: Vec<_> =
            rows.as_array().expect(CONTRACT).iter().map(|row| row["entry"]["at"].clone()).collect();
        assert_eq!(
            actual, timestamps,
            "{} {channel}: source timestamps must be retained ({CONTRACT})",
            case["id"]
        );
    }
    let expected_path = root.join(case["expected"].as_str().expect(CONTRACT));
    let mut expected = read_json(&expected_path);
    if std::env::var_os("UPDATE_CONTENT_CONTRACT").is_some() {
        preserve_oracles(&mut expected["source"], &original);
        preserve_oracles(&mut expected["archive"], &archived);
        std::fs::write(&expected_path, serde_json::to_string_pretty(&expected).expect(CONTRACT) + "\n")
            .expect(CONTRACT);
    }
    assert_rows(&original, &expected["source"], &case["id"], "original");
    assert_rows(&archived, &expected["archive"], &case["id"], "archive");
    drop(engine);
    data.close().expect(CONTRACT);
    home.close().expect(CONTRACT);
}

fn source_timestamps(root: &Path, case: &Value) -> Vec<Value> {
    let raw = std::fs::read_to_string(root.join("..").join(case["fixture"].as_str().expect(CONTRACT)))
        .expect(CONTRACT);
    let lines: Vec<_> = raw.lines().collect();
    case["timestampLines"]
        .as_array()
        .expect(CONTRACT)
        .iter()
        .map(|line| {
            let record: Value =
                serde_json::from_str(lines[line.as_u64().expect(CONTRACT) as usize - 1]).expect(CONTRACT);
            let at = OffsetDateTime::parse(record["timestamp"].as_str().expect(CONTRACT), &Rfc3339)
                .expect(CONTRACT);
            json!(i64::try_from(at.unix_timestamp_nanos() / 1_000_000).expect(CONTRACT))
        })
        .collect()
}

fn copy_source(root: &Path, case: &Value, home: &Path) -> PathBuf {
    assert!(
        matches!(case["provenance"]["kind"].as_str(), Some("real-cli-sanitized" | "paired-native-capture")),
        "source provenance must be explicit ({CONTRACT})"
    );
    let original = std::fs::read_to_string(root.join("..").join(case["fixture"].as_str().expect(CONTRACT)))
        .expect(CONTRACT);
    let lines: Vec<_> = original.lines().collect();
    let selected = case["lines"]
        .as_array()
        .expect(CONTRACT)
        .iter()
        .map(|line| lines[line.as_u64().expect(CONTRACT) as usize - 1])
        .collect::<Vec<_>>()
        .join("\n");
    let directory = if case["agent"] == "claude-code" { "claude" } else { "codex" };
    let path = home.join(directory).join(case["relativePath"].as_str().expect(CONTRACT));
    std::fs::create_dir_all(path.parent().expect(CONTRACT)).expect(CONTRACT);
    std::fs::write(&path, selected + "\n").expect(CONTRACT);
    path
}

fn history_rows(
    adapters: &[SourceAdapter],
    reader: &catch_store::Reader,
    agent: &str,
    session: &str,
    source_available: bool,
) -> Value {
    let history = history::read(adapters, reader, agent, session).expect(CONTRACT);
    assert_eq!(history.source_available, source_available, "{CONTRACT}");
    Value::Array(
        history
            .entries
            .iter()
            .map(|entry| {
                let detail = (entry.detail_bytes > 0 && entry.unavailable_bytes == 0)
                    .then(|| history::detail(adapters, reader, agent, session, &entry.id).expect(CONTRACT));
                json!({"entry": project(entry), "detail":detail})
            })
            .collect(),
    )
}

fn project(entry: &ChatEntry) -> Value {
    let mut value = serde_json::to_value(entry).expect(CONTRACT);
    value.as_object_mut().expect(CONTRACT).remove("id");
    value
}

fn preserve_oracles(expected: &mut Value, actual: &Value) {
    let rows = actual.as_array().expect(CONTRACT);
    assert_eq!(
        expected.as_array().expect(CONTRACT).len(),
        rows.len(),
        "review row identities before updating: {actual:#}"
    );
    for (expected, actual) in expected.as_array_mut().expect(CONTRACT).iter_mut().zip(rows) {
        expected["entry"] = actual["entry"].clone();
        expected["detail"] = actual["detail"].clone();
    }
}

fn assert_rows(actual: &Value, expected: &Value, case: &Value, state: &str) {
    let semantic = Value::Array(
        expected
            .as_array()
            .expect(CONTRACT)
            .iter()
            .map(|row| json!({"entry":row["entry"],"detail":row["detail"]}))
            .collect(),
    );
    assert_eq!(actual, &semantic, "{case} {state}: update only after source review ({CONTRACT})");
}

fn read_json(path: &Path) -> Value {
    serde_json::from_str(&std::fs::read_to_string(path).expect(CONTRACT)).expect(CONTRACT)
}
