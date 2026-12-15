//! Validates only explicitly supplied synthetic recordings; it never discovers the process home.
use std::collections::BTreeSet;
use std::path::Path;
use std::process::ExitCode;

use catch_domain::{Event, FileRole, HostEnv};
use catch_source::{DiscoveredFile, SourceAdapter};
use serde_json::Value;

const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;

fn main() -> ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let result = match args.as_slice() {
        [root] => check(Path::new(root)),
        _ => Err("usage: check_agent_format <isolated-recording-directory>".into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("FORMAT_FAILED: {error}");
            ExitCode::FAILURE
        }
    }
}

fn check(root: &Path) -> Result<(), String> {
    let root = root.canonicalize().map_err(|error| error.to_string())?;
    check_tree(&root, &mut 0)?;
    let manifest: Value = serde_json::from_str(
        &std::fs::read_to_string(root.join("manifest.json")).map_err(|error| error.to_string())?,
    )
    .map_err(|error| error.to_string())?;
    let mut host = HostEnv {
        home: root.join("unused-home"),
        vars: [
            ("CLAUDE_CONFIG_DIR".into(), root.join("claude-code").into_os_string()),
            ("CODEX_HOME".into(), root.join("codex").into_os_string()),
        ]
        .into(),
    };
    for adapter in catch_registry::adapters(&host) {
        let agent = adapter.id.as_str();
        verify(&adapter, &root, &manifest[agent]).map_err(|error| format!("{agent}: {error}"))?;
        println!("{agent}: adapter discovery, raw types, stripped records and every scripted turn verified");
    }
    // A separate home prevents the CLI thread from satisfying the desktop expectations.
    host.vars.insert("CODEX_HOME".into(), root.join("codex-desktop").into_os_string());
    let desktop = catch_adapter_codex::adapter(&host);
    verify(&desktop, &root, &manifest["codex-desktop"]).map_err(|error| format!("codex-desktop: {error}"))?;
    println!("codex-desktop: paginated app-server recording verified");
    Ok(())
}

/// Reject links before adapter discovery can traverse any CLI-produced directory.
fn check_tree(directory: &Path, count: &mut usize) -> Result<(), String> {
    for entry in std::fs::read_dir(directory).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        *count += 1;
        if *count > 256 {
            return Err("recording tree has too many entries".into());
        }
        let metadata = entry.path().symlink_metadata().map_err(|error| error.to_string())?;
        if metadata.is_dir() {
            check_tree(&entry.path(), count)?;
        } else if !metadata.is_file() || metadata.len() > MAX_FILE_BYTES {
            return Err("recording tree contains a link, special file or oversized file".into());
        }
    }
    Ok(())
}

/// What Catch made of every recorded file of one agent.
#[derive(Default)]
struct Seen {
    /// In order; `null` is a prompt of images alone, as the manifest lists it.
    prompts: Vec<Value>,
    replies: Vec<Value>,
    writes: BTreeSet<String>,
    sidechains: u64,
    sessions: BTreeSet<String>,
    versions: BTreeSet<String>,
}

fn verify(adapter: &SourceAdapter, root: &Path, expected: &Value) -> Result<(), String> {
    let discovery = adapter.reader.discover();
    if !discovery.failures.is_empty() {
        return Err(format!("source discovery failed: {:?}", discovery.failures));
    }
    if discovery.files.is_empty() || discovery.files.len() > 16 {
        return Err(format!("expected 1–16 session files, found {}", discovery.files.len()));
    }
    let mut seen = Seen::default();
    for file in &discovery.files {
        read(adapter, root, file, &mut seen)?;
    }
    for (name, actual) in [("prompts", seen.prompts), ("replies", seen.replies)] {
        let wanted = expected[name].as_array().ok_or_else(|| format!("missing expected {name}"))?;
        if wanted.is_empty() || actual != *wanted {
            return Err(format!("{name} differ from the scripted turns: {actual:?}"));
        }
    }
    let writes: BTreeSet<_> = expected["writes"]
        .as_array()
        .ok_or("missing expected writes")?
        .iter()
        .filter_map(|path| path.as_str().map(str::to_owned))
        .collect();
    if seen.writes != writes {
        return Err(format!("file writes differ from the scripted tool calls: {:?}", seen.writes));
    }
    if expected["sidechains"].as_u64() != Some(seen.sidechains) {
        return Err(format!(
            "expected {} sub-agent files, found {}",
            expected["sidechains"], seen.sidechains
        ));
    }
    for (name, actual) in [("session", seen.sessions), ("version", seen.versions)] {
        let wanted = expected[name].as_str().ok_or_else(|| format!("missing expected {name}"))?;
        if actual != BTreeSet::from([wanted.to_owned()]) {
            return Err(format!("{name} mismatch: expected {wanted}, found {actual:?}"));
        }
    }
    Ok(())
}

/// Checks one file's raw records, then reads it as a sync does and keeps what the user would see.
fn read(adapter: &SourceAdapter, root: &Path, file: &DiscoveredFile, seen: &mut Seen) -> Result<(), String> {
    let path = adapter.reader.source_path(&file.path).map_err(|error| error.to_string())?;
    let path = path.canonicalize().map_err(|error| error.to_string())?;
    if !path.starts_with(root) {
        return Err("a discovered session escaped the isolated recording directory".into());
    }
    let metadata = path.metadata().map_err(|error| error.to_string())?;
    if !metadata.is_file() || metadata.len() > MAX_FILE_BYTES {
        return Err("session is not a bounded regular file".into());
    }
    let original = std::fs::read(&path).map_err(|error| error.to_string())?;
    let text = std::str::from_utf8(&original).map_err(|error| error.to_string())?;
    if !text.ends_with('\n') {
        return Err("the CLI left an incomplete JSONL tail after exiting".into());
    }
    for (line, record) in text.lines().enumerate() {
        let record: Value = serde_json::from_str(record)
            .map_err(|error| format!("record {} is not JSON: {error}", line + 1))?;
        check_types(adapter, &record)?;
    }
    let main = file.role == FileRole::Main;
    seen.sidechains += u64::from(!main);
    let mut cursor = None;
    while let Some(batch) = adapter.reader.read(file, cursor.as_ref()).map_err(|error| error.to_string())? {
        if cursor.as_ref().is_some_and(|last: &catch_domain::Cursor| last.offset >= batch.cursor.offset) {
            return Err("source reader made no progress".into());
        }
        for record in &batch.records {
            let parsed = adapter.parser.parse(record);
            seen.sessions.extend(parsed.session_id);
            seen.versions.extend(parsed.agent_version);
            for event in parsed.events {
                match event {
                    // The conversation shows only its main file's words; a sub-agent's are not the user's.
                    Event::Prompt { text } if main => seen.prompts.push(text.into()),
                    Event::ImagePrompt if main => seen.prompts.push(Value::Null),
                    Event::Reply { text } if main => seen.replies.push(text.into()),
                    Event::FileWritten { path, .. } => drop(seen.writes.insert(path)),
                    Event::Unknown { record_type, .. } => {
                        return Err(format!("unknown parsed record: {record_type}"));
                    }
                    _ => (),
                }
            }
        }
        cursor = Some(batch.cursor);
    }
    if std::fs::read(&path).map_err(|error| error.to_string())? != original {
        return Err("adapter validation changed an original session".into());
    }
    Ok(())
}

/// Raw records must pass the same vocabulary and shape checks the product reports.
fn check_types(adapter: &SourceAdapter, record: &Value) -> Result<(), String> {
    for event in adapter.parser.parse(&record.to_string()).events {
        // Both diagnostic groups stop the check, even for records with no indexed facts.
        if let Event::Unknown { record_type, .. } = event {
            return Err(format!(
                "unreviewed raw record type {record_type}; review docs/agent-format-drift.md"
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parser_ignored_new_progress_is_still_format_drift() {
        let root = tempfile::tempdir().unwrap();
        let host = HostEnv { home: root.path().into(), vars: Default::default() };
        let adapter = catch_registry::adapters(&host).into_iter().find(|a| a.id.as_str() == "codex").unwrap();
        for (payload, unknown) in [
            (json!({"type":"new_progress"}), "event_msg:new_progress"),
            (json!({"type":"item_completed", "item":{"type":"NewItem"}}), "event_msg:item_completed:NewItem"),
        ] {
            let record = json!({"type":"event_msg", "payload":payload});
            let error = check_types(&adapter, &record).unwrap_err();
            assert!(error.contains(unknown));
        }
    }

    #[test]
    fn unreviewed_metadata_the_user_is_not_told_about_is_still_format_drift() {
        let root = tempfile::tempdir().unwrap();
        let host = HostEnv { home: root.path().into(), vars: Default::default() };
        let adapter =
            catch_registry::adapters(&host).into_iter().find(|a| a.id.as_str() == "claude-code").unwrap();
        let record = json!({"type":"future-metadata", "sessionId":"s1"});
        assert!(matches!(
            adapter.parser.parse(&record.to_string()).events[..],
            [Event::Unknown { metadata: true, .. }]
        ));
        assert!(check_types(&adapter, &record).unwrap_err().contains("future-metadata"));
    }

    #[test]
    fn missing_recordings_cannot_pass_as_empty_success() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("manifest.json"), "{}").unwrap();
        assert!(check(root.path()).unwrap_err().contains("found 0"));
    }

    #[test]
    fn recorded_resume_preserves_both_turns_and_detects_a_missing_reply() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("projects/demo");
        std::fs::create_dir_all(&project).unwrap();
        let path = project.join("session.jsonl");
        let fixture =
            include_str!("../../../fixtures/claude-code/2.1.330/projects/example-demo/session-format.jsonl");
        std::fs::write(&path, fixture).unwrap();
        let host = HostEnv {
            home: root.path().into(),
            vars: [("CLAUDE_CONFIG_DIR".into(), root.path().to_str().unwrap().into())].into(),
        };
        let adapter =
            catch_registry::adapters(&host).into_iter().find(|a| a.id.as_str() == "claude-code").unwrap();
        let expected = json!({
            "version":"2.1.330", "session":"session-format",
            "prompts":["CATCH_FORMAT_FIRST", "CATCH_FORMAT_SECOND"],
            "replies":["CATCH_FORMAT_REPLY_FIRST", "CATCH_FORMAT_REPLY_SECOND"],
            "writes":[], "sidechains":0
        });
        let canonical_root = root.path().canonicalize().unwrap();
        verify(&adapter, &canonical_root, &expected).unwrap();
        let missing = fixture
            .lines()
            .filter(|line| !line.contains("CATCH_FORMAT_REPLY_SECOND"))
            .collect::<Vec<_>>()
            .join("\n")
            + "\n";
        std::fs::write(&path, missing).unwrap();
        assert!(verify(&adapter, &canonical_root, &expected).unwrap_err().contains("replies differ"));
    }

    /// One Claude Code record of session `s1` with the fields every recorded record carries.
    fn record(uuid: &str, parent: Value, mut fields: Value) -> String {
        for (key, value) in [("sessionId", json!("s1")), ("version", json!("2.1.330")), ("uuid", json!(uuid))]
        {
            fields[key] = value;
        }
        fields["parentUuid"] = parent;
        fields["timestamp"] = json!("2026-12-03T00:00:00Z");
        fields.to_string() + "\n"
    }

    fn message(role: &str, content: Value) -> Value {
        let mut message = json!({"type":role, "message":{"role":role}});
        message["message"]["content"] = content;
        message
    }

    fn claude_adapter(root: &Path) -> SourceAdapter {
        let host = HostEnv {
            home: root.into(),
            vars: [("CLAUDE_CONFIG_DIR".into(), root.to_str().unwrap().into())].into(),
        };
        catch_registry::adapters(&host).into_iter().find(|a| a.id.as_str() == "claude-code").unwrap()
    }

    #[test]
    fn a_sub_agent_adds_a_file_and_its_writes_but_no_words_of_the_user() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("projects/demo");
        let side = project.join("s1/subagents");
        std::fs::create_dir_all(&side).unwrap();
        let reply = json!([{"type":"text", "text":"CATCH_FORMAT_REPLY_AGENT"}]);
        let main = record("u1", Value::Null, message("user", json!("CATCH_FORMAT_AGENT")))
            + &record("a1", json!("u1"), message("assistant", reply));
        std::fs::write(project.join("s1.jsonl"), main).unwrap();
        let mut prompt = message("user", json!("CATCH_FORMAT_SUBAGENT"));
        prompt["isSidechain"] = json!(true);
        let mut wrote = message("user", json!([{"type":"tool_result", "tool_use_id":"t1", "content":"ok"}]));
        wrote["isSidechain"] = json!(true);
        wrote["toolUseResult"] = json!({"type":"create", "filePath":"/w/note.txt"});
        let side_file = record("s1", Value::Null, prompt) + &record("s2", json!("s1"), wrote);
        std::fs::write(side.join("agent-a1.jsonl"), side_file).unwrap();
        let adapter = claude_adapter(root.path());
        let mut expected = json!({
            "version":"2.1.330", "session":"s1",
            "prompts":["CATCH_FORMAT_AGENT"], "replies":["CATCH_FORMAT_REPLY_AGENT"],
            "writes":["/w/note.txt"], "sidechains":1
        });
        let canonical_root = root.path().canonicalize().unwrap();
        verify(&adapter, &canonical_root, &expected).unwrap();
        expected["writes"] = json!([]);
        assert!(verify(&adapter, &canonical_root, &expected).unwrap_err().contains("file writes differ"));
        expected["writes"] = json!(["/w/note.txt"]);
        expected["sidechains"] = json!(0);
        assert!(verify(&adapter, &canonical_root, &expected).unwrap_err().contains("sub-agent files"));
    }

    #[test]
    fn queued_input_and_an_image_alone_are_prompts_in_place_and_tool_results_are_not() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("projects/demo");
        std::fs::create_dir_all(&project).unwrap();
        let image = json!({"type":"image", "source":{"type":"base64", "media_type":"image/png", "data":"iVBORw0KGgo="}});
        let tool = |id: &str, name: &str, path: &str| {
            message(
                "assistant",
                json!([{"type":"tool_use", "id":id, "name":name, "input":{"file_path":path}}]),
            )
        };
        let reply = |text: &str| message("assistant", json!([{"type":"text", "text":text}]));
        let mut failed = message(
            "user",
            json!([{"type":"tool_result", "tool_use_id":"t1", "is_error":true, "content":"<tool_use_error>ENOTDIR</tool_use_error>"}]),
        );
        failed["toolUseResult"] = json!("Error calling tool (Write): ENOTDIR: not a directory");
        let queued = json!({"type":"attachment", "attachment":{
            "type":"queued_command", "commandMode":"prompt", "origin":{"kind":"human"},
            "prompt":[{"type":"text", "text":"CATCH_FORMAT_QUEUED"}]}});
        let mut read =
            message("user", json!([{"type":"tool_result", "tool_use_id":"t2", "content":[image]}]));
        read["toolUseResult"] = json!({"type":"image", "file":{"type":"image/png"}});
        let mut records = vec![
            message("user", json!("CATCH_FORMAT_BUSY")),
            tool("t1", "Write", "/w/note.txt/blocked.txt"),
            failed,
            queued,
            reply("CATCH_FORMAT_REPLY_QUEUED"),
            message("user", json!([image])),
            tool("t2", "Read", "/w/read.png"),
            read,
            reply("CATCH_FORMAT_REPLY_IMAGE"),
        ];
        let canonical_root = root.path().canonicalize().unwrap();
        let adapter = claude_adapter(root.path());
        let check = |records: &[Value]| {
            let mut parent = Value::Null;
            let mut session = String::new();
            for (index, fields) in records.iter().enumerate() {
                session += &record(&format!("r{index}"), parent, fields.clone());
                parent = json!(format!("r{index}"));
            }
            std::fs::write(project.join("s1.jsonl"), session).unwrap();
            verify(
                &adapter,
                &canonical_root,
                &json!({
                    "version":"2.1.330", "session":"s1",
                    "prompts":["CATCH_FORMAT_BUSY", "CATCH_FORMAT_QUEUED", null],
                    "replies":["CATCH_FORMAT_REPLY_QUEUED", "CATCH_FORMAT_REPLY_IMAGE"],
                    "writes":[], "sidechains":0
                }),
            )
        };
        check(&records).unwrap();
        // Without its human origin, queued input looks like a busy-turn notification and is lost.
        records[3]["attachment"]["origin"] = Value::Null;
        assert!(check(&records).unwrap_err().contains("prompts differ"));
        records[3]["attachment"]["origin"] = json!({"kind":"human"});
        // An image prompt written like injected context is not the user's.
        records[5]["isMeta"] = json!(true);
        assert!(check(&records).unwrap_err().contains("prompts differ"));
        records[5]["isMeta"] = json!(false);
        // A failed write reported as a written file would count.
        records[2]["toolUseResult"] = json!({"type":"create", "filePath":"/w/note.txt/blocked.txt"});
        assert!(check(&records).unwrap_err().contains("file writes differ"));
    }

    #[cfg(unix)]
    #[test]
    fn cli_generated_links_are_refused_before_discovery() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), root.path().join("claude-code")).unwrap();
        assert!(check(root.path()).unwrap_err().contains("contains a link"));
    }
}
