//! Constructed upgrade case: a Claude edit archived before fingerprints, whose session file is
//! gone. Never read or modify a real agent home.
use std::fs;

use catch_domain::{FileRole, HostEnv, HunkRange, LineSelection, MatchedOn};
use catch_engine::Engine;
use catch_store::{FileKey, Writer};
use serde_json::{Value, json};

#[test]
fn an_edit_archived_before_fingerprints_is_found_and_placed_by_its_line_markers_once_its_session_is_gone() {
    let home = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let host = HostEnv { home: home.path().into(), vars: Default::default() };
    let session = home.path().join(".claude/projects/demo/session.jsonl");
    fs::create_dir_all(session.parent().unwrap()).unwrap();
    let file = home.path().join("demo/calc.py");
    let path = file.to_string_lossy().into_owned();
    let edit = json!({"type":"user", "uuid":"u1", "sessionId":"edit", "cwd":"/demo",
        "timestamp":"2026-11-20T08:29:00Z",
        "message":{"role":"user", "content":[{"type":"tool_result", "tool_use_id":"t1", "content":"ok"}]},
        "toolUseResult":{"filePath":path, "structuredPatch":[{"oldStart":1, "oldLines":2, "newStart":1,
            "newLines":2, "lines":["-def sub(a, b):", "+def subtract(a, b):", "     return a - b"]}]}});
    fs::write(&session, format!("{edit}\n")).unwrap();

    let adapters = catch_registry::adapters(&host);
    let source = adapters.iter().find(|a| a.id.as_str() == "claude-code").unwrap();
    let found = source.reader.discover().files.into_iter().find(|f| f.path == session).unwrap();
    let batch = source.reader.read(&found, None).unwrap().unwrap();
    // As the archive kept it before fingerprints: the same record without one.
    let legacy: Vec<String> = batch
        .records
        .iter()
        .map(|line| {
            let mut record: Value = serde_json::from_str(line).unwrap();
            record.as_object_mut().unwrap().remove(catch_source::fingerprint::FINGERPRINT);
            record.to_string()
        })
        .collect();
    let session_text = found.path.to_string_lossy();
    let key = FileKey { agent: "claude-code", path: &session_text };
    let mut writer = Writer::open(data.path()).unwrap();
    writer.append(key, FileRole::Main, &batch.cursor, &legacy, 10).unwrap();
    writer.reparse_on_parser_change("claude-code", 1).unwrap();
    drop(writer);
    fs::remove_file(&session).unwrap();

    let mut engine = Engine::new(Writer::open(data.path()).unwrap(), adapters, host.clone());
    assert!(engine.sync().unwrap().failures.is_empty());
    let selection =
        LineSelection { first: 1, lines: vec!["def subtract(a, b):".into(), "    return a - b".into()] };
    let adapters = catch_registry::adapters(&host);
    let found =
        catch_engine::file_history::masked_line_history(engine.reader(), &adapters, &path, &selection, true)
            .unwrap();
    let lines = &found.lines;
    let added = &lines.conversations[0].conversation.writes[0];
    // The line it kept is told from the one it added, though only their markers are left.
    assert_eq!(
        (added.matched_on, added.exact.as_slice(), lines.unmatched.as_slice()),
        (MatchedOn::LineMarkers, &[1][..], &[2][..])
    );
    assert_eq!(lines.unread, 0);

    // Its change is shown as where it changed lines and how many, from the same markers.
    let mut history = catch_engine::file_history::masked_file_history(engine.reader(), &path).unwrap();
    catch_engine::file_history::read_masked_changes(engine.reader(), &adapters, &mut history).unwrap();
    let changed = HunkRange { old_start: 1, old_lines: 2, new_start: 1, new_lines: 2, added: 1, removed: 1 };
    assert_eq!(history.history.file.conversations[0].writes[0].ranges, Some(vec![changed]));
    drop(engine);
    data.close().unwrap();
    home.close().unwrap();
}
