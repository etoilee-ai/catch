//! Runs the adapter over every recorded Claude Code version in `fixtures/claude-code/` and
//! snapshots what the archive keeps and what the parser finds. A change in either shows up as a
//! snapshot diff to review.

use std::path::{Path, PathBuf};

use catch_domain::{Event, FileRole, HostEnv};
use serde_json::{Value, json};

fn versions() -> Vec<PathBuf> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/claude-code");
    let mut dirs: Vec<PathBuf> = std::fs::read_dir(root)
        .expect("fixtures/claude-code exists")
        .map(|e| e.expect("readable fixture entry").path())
        .filter(|p| p.is_dir())
        .collect();
    dirs.sort();
    dirs
}

#[test]
fn every_fixture_version() {
    for version in versions() {
        let name = version.file_name().unwrap().to_str().unwrap().to_owned();
        let host = HostEnv {
            home: PathBuf::from("/nonexistent"),
            vars: [("CLAUDE_CONFIG_DIR".into(), version.as_os_str().to_owned())].into(),
        };
        let adapter = catch_adapter_claude_code::adapter(&host);
        let files = adapter.reader.discover().files;
        let mut summary = Vec::new();
        for file in &files {
            let batch = adapter.reader.read(file, None).unwrap().unwrap();
            if file.role == FileRole::Sidechain {
                let raw = std::fs::read_to_string(&file.path).unwrap();
                let origin = adapter.parser.history_branch_origin(raw.lines().next().unwrap()).unwrap();
                let archived = adapter.parser.history_branch_origin(&batch.records[0]).unwrap();
                assert_eq!(origin, archived);
                assert_eq!(
                    file.path.file_stem().unwrap().to_str().unwrap().strip_prefix("agent-"),
                    Some(origin.id.as_str())
                );
                assert!(batch.records.iter().all(|line| adapter.parser.history(line, "main").is_empty()));
                assert!(batch.records.iter().any(|line| {
                    !adapter
                        .parser
                        .history_branch_items(
                            line,
                            "child",
                            Some(catch_source::HistoryNeighbors { archived: true, ..Default::default() }),
                        )
                        .is_empty()
                }));
            }
            let source = std::fs::read_to_string(&file.path).unwrap();
            for (raw, archived) in source.lines().zip(&batch.records) {
                let before: Value = serde_json::from_str(raw).unwrap();
                let after: Value = serde_json::from_str(archived).unwrap();
                catch_source::archive_contract::assert_archive_structure(&before, &after);
                assert_eq!(adapter.parser.parse(raw), adapter.parser.parse(archived), "{raw}");
                for (record, is_archive) in [(raw, false), (archived.as_str(), true)] {
                    let parsed = adapter.parser.parse(record);
                    let list = adapter.parser.history_record(
                        record,
                        "record",
                        parsed.session_id.as_deref().unwrap_or("fixture"),
                        catch_source::HistoryNeighbors { archived: is_archive, ..Default::default() },
                    );
                    assert_eq!(list.session_id, parsed.session_id);
                    assert_eq!(list.at, parsed.at);
                    let full = catch_source::history::list_items(
                        adapter.parser.history_with_neighbors(
                            record,
                            "record",
                            catch_source::HistoryNeighbors { archived: is_archive, ..Default::default() },
                        ),
                        is_archive,
                    );
                    assert_eq!(list.items.len(), full.len());
                    for (list, full) in list.items.iter().zip(full) {
                        assert_eq!(
                            serde_json::to_value(&list.entry).unwrap(),
                            serde_json::to_value(&full.entry).unwrap()
                        );
                        assert_eq!(list.detail.is_some(), full.detail.is_some());
                    }
                }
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
        let sidechains = if name == "2.1.328" { 1 } else { 0 };
        assert_eq!(files.iter().filter(|f| f.role == FileRole::Sidechain).count(), sidechains, "{name}");
        // ACP's serde_json feature must not change the archive contract snapshots.
        summary.iter_mut().for_each(Value::sort_all_objects);
        insta::assert_json_snapshot!(format!("claude-code-{name}"), summary);
    }
}

#[test]
fn main_file_prompts_are_what_the_user_typed() {
    for version in versions() {
        let host = HostEnv {
            home: version.clone(),
            vars: [("CLAUDE_CONFIG_DIR".into(), version.to_str().unwrap().into())].into(),
        };
        let adapter = catch_adapter_claude_code::adapter(&host);
        let main_prompts: Vec<String> = adapter
            .reader
            .discover()
            .files
            .iter()
            .filter(|file| file.role == FileRole::Main)
            .flat_map(|file| adapter.reader.read(file, None).unwrap().unwrap().records)
            .flat_map(|record| adapter.parser.parse(&record).events)
            .filter_map(|event| match event {
                Event::Prompt { text } => Some(text),
                _ => None,
            })
            .collect();
        let expected = match version.file_name().unwrap().to_str().unwrap() {
            "2.1.325" => vec![
                "Reply exactly: CONTENT-SEED.",
                "Read src/view.tsx. Run `sh -c 'printf \"A\\nB\\n\" >&2; exit 7'`. Then reply only `[view](src/view.tsx:3)`.",
                "Reply with FIRST_REPLY.",
                "Reply with SECOND_REPLY.",
            ],
            "2.1.328" => {
                vec![
                    "看看这个开工计划有没有正确性问题，能不能据此开工",
                    "把结论整理成一份 md 文件，我转给同事",
                ]
            }
            "2.1.330" => vec![
                "Check the example project and run its tests.",
                "CATCH_FORMAT_FIRST",
                "CATCH_FORMAT_SECOND",
            ],
            "2.1.332" | "2.1.335" | "2.1.337" | "2.1.358" => vec![],
            other => panic!("declare expected prompts for fixture version {other}"),
        };
        assert_eq!(main_prompts, expected);
    }
}

#[test]
fn session_names_and_ownership_are_metadata_not_conversation_turns() {
    let version = versions().into_iter().find(|path| path.ends_with("2.1.325")).unwrap();
    let host = HostEnv {
        home: version.clone(),
        vars: [("CLAUDE_CONFIG_DIR".into(), version.to_str().unwrap().into())].into(),
    };
    let adapter = catch_adapter_claude_code::adapter(&host);
    let files = adapter.reader.discover().files;
    let file = files
        .iter()
        .find(|file| file.path.to_string_lossy().contains("example-demo"))
        .expect("metadata fixture");
    let raw = std::fs::read_to_string(&file.path).unwrap();
    let archived = adapter.reader.read(file, None).unwrap().unwrap();
    for records in [raw.lines().collect::<Vec<_>>(), archived.records.iter().map(String::as_str).collect()] {
        assert_eq!(
            adapter.parser.parse(records[0]).events,
            [Event::SessionTitle { text: "Example session name".into(), manual: true }],
        );
        for record in &records[1..3] {
            assert!(adapter.parser.parse(record).events.is_empty(), "{record}");
        }
        assert!(records[..3].iter().all(|record| adapter.parser.history(record, "metadata").is_empty()));
    }
}
