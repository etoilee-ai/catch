//! Runs the adapter over every recorded Codex version in `fixtures/codex/` and snapshots what the
//! archive keeps and what the parser finds. A change in either shows up as a snapshot diff to
//! review.

use std::path::{Path, PathBuf};

use catch_domain::{ChatImageSender, ChatKind, Event, HostEnv, WriteAction};
use catch_source::{HistoryNeighbors, SourceAdapter};
use serde_json::{Value, json};

#[test]
fn combined_history_preserves_fixture_metadata_and_neighbor_sensitive_items() {
    for version in versions() {
        let adapter = adapter(&version);
        for file in adapter.reader.discover().files {
            let source = std::fs::read_to_string(&file.path).unwrap();
            let archived = adapter.reader.read(&file, None).unwrap().unwrap().records;
            for (records, archived) in
                [(source.lines().map(str::to_owned).collect::<Vec<_>>(), false), (archived, true)]
            {
                for (index, record) in records.iter().enumerate() {
                    let previous = index.checked_sub(1).map(|index| records[index].as_str());
                    let next = records.get(index + 1).map(String::as_str);
                    let neighbors =
                        || HistoryNeighbors { archived, previous, next: next.map(|record| (record, "next")) };
                    let parsed = adapter.parser.parse(record);
                    let session = parsed.session_id.as_deref().unwrap_or("fixture");
                    let history = adapter.parser.history_record(record, "current", session, neighbors());
                    assert_eq!(history.session_id, parsed.session_id, "{record}");
                    assert_eq!(history.at, parsed.at, "{record}");
                    assert_eq!(
                        items_json(history.items),
                        items_json(catch_source::history::list_items(
                            adapter.parser.history_with_neighbors(record, "current", neighbors()),
                            archived
                        )),
                        "{record}"
                    );
                }
            }
        }
    }
}
fn items_json<D>(items: Vec<catch_domain::HistoryItem<D>>) -> Value {
    json!(
        items
            .into_iter()
            .map(|item| json!({"entry": item.entry, "detail": item.detail.is_some()}))
            .collect::<Vec<_>>()
    )
}

fn versions() -> Vec<PathBuf> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/codex");
    let mut dirs: Vec<PathBuf> = std::fs::read_dir(root)
        .expect("fixtures/codex exists")
        .map(|e| e.expect("readable fixture entry").path())
        .filter(|p| p.is_dir())
        .collect();
    dirs.sort();
    dirs
}

fn version(name: &str) -> PathBuf {
    versions().into_iter().find(|path| path.ends_with(name)).expect("recorded version")
}

/// The fixture directory stands for `CODEX_HOME`.
fn adapter(version: &Path) -> SourceAdapter {
    let host = HostEnv {
        home: PathBuf::from("/nonexistent"),
        vars: [("CODEX_HOME".into(), version.as_os_str().to_owned())].into(),
    };
    catch_adapter_codex::adapter(&host)
}

fn events(version: &Path) -> Vec<Event> {
    let adapter = adapter(version);
    let files = adapter.reader.discover().files;
    files
        .iter()
        .flat_map(|file| {
            adapter.reader.read(file, None).expect("readable fixture").expect("new content").records
        })
        .flat_map(|record| adapter.parser.parse(&record).events)
        .collect()
}

#[test]
fn every_fixture_version() {
    for version in versions() {
        let name = version.file_name().unwrap().to_str().unwrap().to_owned();
        let adapter = adapter(&version);
        let discovery = adapter.reader.discover();
        assert!(discovery.failures.is_empty(), "{name}: {:?}", discovery.failures);
        let mut summary = Vec::new();
        for file in &discovery.files {
            let batch = adapter.reader.read(file, None).unwrap().unwrap();
            let source = std::fs::read_to_string(&file.path).unwrap();
            for (raw, archived) in source.lines().zip(&batch.records) {
                let before: Value = serde_json::from_str(raw).unwrap();
                let after: Value = serde_json::from_str(archived).unwrap();
                catch_source::archive_contract::assert_archive_structure(&before, &after);
                assert_eq!(adapter.parser.parse(raw), adapter.parser.parse(archived), "{raw}");
            }
            let records: Vec<Value> = batch
                .records
                .iter()
                .map(|record| {
                    let parsed = adapter.parser.parse(record);
                    let archived: Value = serde_json::from_str(record).unwrap();
                    let mut facts = json!({
                        "archived": archived,
                        "events": parsed.events,
                        "session": parsed.session_id,
                        "at": parsed.at,
                        "cwd": parsed.cwd,
                        "git_branch": parsed.git_branch,
                        "repository_url": parsed.repository_url,
                        "forked_from": parsed.forked_from,
                        "agent_version": parsed.agent_version,
                    });
                    if !parsed.input.is_legacy() {
                        facts["input"] = json!(parsed.input);
                    }
                    facts
                })
                .collect();
            let relative = file.path.strip_prefix(&version).unwrap().to_str().unwrap().replace('\\', "/");
            summary.push(json!({ "file": relative, "role": file.role, "records": records }));
        }
        summary.iter_mut().for_each(Value::sort_all_objects);
        insta::assert_json_snapshot!(format!("codex-{name}"), summary);
    }
}

#[test]
fn only_explicit_attached_metadata_requires_own_messages() {
    let raw = include_str!(
        "../../../../fixtures/codex/0.169.1/sessions/2026/11/22/rollout-2026-11-22T00-04-52-00000000-0000-4000-8000-000000000002.jsonl"
    );
    for record in [raw.to_owned(), catch_adapter_codex::archive_record(raw)] {
        let attached = catch_adapter_codex::parse_record(&record);
        assert!(attached.requires_message);
        assert_eq!(attached.session_id.as_deref(), Some("00000000-0000-4000-8000-000000000002"));
        let mut fork: Value = serde_json::from_str(&record).unwrap();
        for flag in [Value::Bool(false), Value::Null, json!("true")] {
            fork["payload"]["attached_thread"] = flag;
            assert!(!catch_adapter_codex::parse_record(&fork.to_string()).requires_message);
        }
    }
}

#[test]
fn prompts_are_what_the_user_typed() {
    let prompts = |version: &Path| -> Vec<String> {
        events(version)
            .into_iter()
            .filter_map(|event| match event {
                Event::Prompt { text } => Some(text),
                _ => None,
            })
            .collect()
    };
    assert_eq!(
        prompts(&version("0.118.0")),
        [
            "create a basic python runtime in rust in @./py. it should not touch anything outside of that folder."
        ]
    );
    assert_eq!(
        prompts(&version("0.170.0")),
        [
            "Create src/notes.py with NOTE = 1, edit src/calc.py, delete src/sub.py with apply_patch, run the tests and reply in one sentence.",
            "Run the shell command python3 -m unittest discover -s tests and report the result in one sentence. Do not change any files.",
        ]
    );
    assert_eq!(prompts(&version("0.171.0-alpha.13")), ["请看这张图片。", "我会手动处理"]);
}

#[test]
fn inter_agent_delivery_metadata_is_preserved_without_a_conversation_turn() {
    let adapter = adapter(&version("0.171.0-alpha.13"));
    let file = adapter
        .reader
        .discover()
        .files
        .into_iter()
        .find(|file| file.path.file_name().unwrap().to_str().unwrap().ends_with("000000000002.jsonl"))
        .unwrap();
    let raw = std::fs::read_to_string(&file.path).unwrap();
    let archived = adapter.reader.read(&file, None).unwrap().unwrap();
    let metadata = raw.lines().last().unwrap();
    let value: Value = serde_json::from_str(metadata).unwrap();
    catch_source::archive_contract::assert_archive_structure(
        &value,
        &serde_json::from_str::<Value>(&archived.records[1]).unwrap(),
    );
    for record in [metadata, &archived.records[1]] {
        assert!(adapter.parser.parse(record).events.is_empty(), "{record}");
        assert!(adapter.parser.history(record, "metadata").is_empty());
    }
    let future = metadata.replace("inter_agent_communication_metadata", "future_metadata");
    assert_eq!(
        adapter.parser.parse(&future).events,
        [Event::Unknown { record_type: "future_metadata".into(), metadata: false }]
    );
}

#[test]
fn files_written_are_the_patches_codex_applied() {
    let written = |version: &Path| -> Vec<(String, WriteAction)> {
        events(version)
            .into_iter()
            .filter_map(|event| match event {
                Event::FileWritten { path, action } => Some((path, action)),
                _ => None,
            })
            .collect()
    };
    let demo = |file: &str| format!("/Users/user/work/demo/py/{file}");
    // Four files added in one patch and one updated; the patch whose verification failed is not
    // among them.
    assert_eq!(
        written(&version("0.118.0")),
        [
            (demo("Cargo.toml"), WriteAction::Created),
            (demo("src/lib.rs"), WriteAction::Created),
            (demo("src/main.rs"), WriteAction::Created),
            (demo("src/runtime.rs"), WriteAction::Created),
            (demo("src/runtime.rs"), WriteAction::Modified),
        ]
    );
    // Added and updated through code mode; the deleted file is not a written one.
    assert_eq!(
        written(&version("0.170.0")),
        [
            ("/TMP/fixture-repo/src/notes.py".to_owned(), WriteAction::Created),
            ("/TMP/fixture-repo/src/calc.py".to_owned(), WriteAction::Modified),
        ]
    );
}

#[test]
fn recorded_cmd_inputs_remain_readable_in_source_and_archived_history() {
    assert_recorded_shell_commands("0.118.0");
}

#[test]
fn recorded_argv_inputs_remain_readable_in_source_and_archived_history() {
    assert_recorded_shell_commands("0.170.0");
}

fn assert_recorded_shell_commands(name: &str) {
    let adapter = adapter(&version(name));
    let mut commands = 0;
    for file in adapter.reader.discover().files {
        let raw = std::fs::read_to_string(file.path).expect("readable recorded session");
        for line in raw.lines() {
            let value: Value = serde_json::from_str(line).expect("JSON fixture record");
            let payload = &value["payload"];
            let expected = if payload["type"] == "function_call" && payload["name"] == "exec_command" {
                let arguments: Value =
                    serde_json::from_str(payload["arguments"].as_str().expect("encoded exec_command input"))
                        .expect("JSON exec_command input");
                arguments["cmd"].as_str().expect("recorded command text").to_owned()
            } else if payload["type"] == "item_completed" && payload["item"]["type"] == "CommandExecution" {
                assert!(payload["item"]["command"].is_array());
                payload["item"]["command"].to_string()
            } else {
                continue;
            };
            for record in [line, &catch_adapter_codex::archive_record(line)] {
                let rows = adapter.parser.history(record, "command");
                let tool =
                    rows.iter().find(|row| row.entry.kind == ChatKind::Tool).expect("tool history row");
                assert_eq!(
                    tool.entry.tool.as_ref().expect("tool facts").command.as_deref(),
                    Some(expected.as_str()),
                    "{name}: {record}"
                );
            }
            commands += 1;
        }
    }
    assert_eq!(commands, 2, "{name}: both recorded commands were checked");
}

#[test]
fn desktop_attachment_is_owned_by_the_matching_user_message() {
    let adapter = adapter(&version("0.171.0-alpha.13"));
    let file = &adapter.reader.discover().files[0];
    let recording = std::fs::read_to_string(&file.path).unwrap();
    let lines: Vec<_> = recording.lines().collect();
    let response = lines[1];
    let user = lines[2];
    let found = adapter.parser.history_with_neighbors(
        response,
        "model",
        HistoryNeighbors { archived: false, previous: None, next: Some((user, "typed")) },
    );
    let [image] = &found[..] else { panic!("one attached image") };
    assert_eq!(image.entry.kind, ChatKind::Image);
    assert_eq!(image.entry.title, "example.png");
    let metadata = image.entry.image.as_ref().unwrap();
    assert_eq!(metadata.sender, ChatImageSender::User);
    assert_eq!(metadata.message_id.as_deref(), Some("typed/0"));
    let bytes: Value = serde_json::from_str(image.detail.as_deref().unwrap()).unwrap();
    assert_eq!(bytes["mimeType"], "image/png");
    assert!(bytes["data"].as_str().unwrap().starts_with("iVBORw0KGgo"));
    let view = adapter.parser.history_with_neighbors(
        user,
        "typed",
        HistoryNeighbors { archived: false, previous: Some(response), next: None },
    );
    assert_eq!(view.len(), 1);
    assert_eq!(view[0].entry.text, "请看这张图片。");

    assert!(adapter.parser.history_with_neighbors(response, "model", HistoryNeighbors::default()).is_empty());
    let unrelated = user.replace("/tmp/example.png", "/tmp/second.png");
    assert!(
        adapter
            .parser
            .history_with_neighbors(
                response,
                "model",
                HistoryNeighbors { archived: false, previous: None, next: Some((&unrelated, "typed")) },
            )
            .is_empty()
    );

    let archive = adapter.reader.read(file, None).unwrap().unwrap().records;
    assert!(!archive.iter().any(|line| line.contains("iVBORw0KGgo")));
    let typed: Value = serde_json::from_str(user).unwrap();
    let indexed = adapter.parser.parse(&archive[2]);
    assert_eq!(indexed.previous_prompt.as_deref(), typed["payload"]["item"]["content"][0]["text"].as_str());
    assert_eq!(indexed.events, [Event::Prompt { text: "请看这张图片。".into() }]);
    let archived = adapter.parser.history_with_neighbors(
        &archive[2],
        "typed",
        HistoryNeighbors { archived: true, previous: Some(&archive[1]), next: None },
    );
    assert_eq!(archived.len(), 2);
    assert_eq!(archived[0].entry.text, "请看这张图片。");
    assert_eq!(archived[1].entry.kind, ChatKind::Image);
    assert!(archived[1].detail.is_none());
}

#[test]
fn recorded_external_title_index() {
    let home = tempfile::tempdir().unwrap();
    std::fs::copy(
        version("0.171.0-alpha.13").join("session_index.jsonl"),
        home.path().join("session_index.jsonl"),
    )
    .unwrap();
    let adapter = adapter(home.path());
    let names = adapter.reader.session_titles();
    assert!(names.failures.is_empty());
    assert_eq!(names.titles.len(), 1);
    assert_eq!(names.titles[0].session_id, "00000000-0000-4000-8000-000000000001");
    assert_eq!(names.titles[0].text, "发布预览版本");
    insta::assert_json_snapshot!(
        "codex-external-titles",
        names
            .titles
            .iter()
            .map(|title| json!({"session": title.session_id, "title": title.text}))
            .collect::<Vec<_>>()
    );
}
