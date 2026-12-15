//! Exercise the production publisher on an isolated CLI snapshot. Only the evaluator gets the map.
use super::{MANIFEST, ensure_default, file, key, load};
use crate::test_support::{add, dir, engine};
use catch_domain::ProjectEdit;
use std::{fs, path::PathBuf};

#[test]
#[ignore = "requires a fresh snapshot from scripts/retrieval-eval/agent-run.ts"]
fn publish_snapshot() {
    let out = PathBuf::from(std::env::var_os("CATCH_RETRIEVAL_TRIAL").expect("missing trial"));
    let base =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target/agent-eval").canonicalize().unwrap();
    assert_eq!(out.canonicalize().unwrap(), out);
    assert_eq!(out.parent().and_then(|p| p.parent()), Some(base.as_path()));
    let data = out.join("data");
    assert_eq!(data.canonicalize().unwrap(), data);
    assert!(!data.join(MANIFEST).exists());
    assert!(out.join("home").is_dir() && data.join("archive.db").is_file());
    let mut app = engine(&data, &out.join("home"));
    app.store.finish_first_run(1).unwrap();
    ensure_default(&data).unwrap();
    app.reconcile_markdown().unwrap();
    let lib = load(&data).unwrap().unwrap();
    let sessions = app.reader().markdown_sessions().unwrap();
    assert_eq!(lib.entries.len(), sessions.len());
    let mut rows = Vec::new();
    for session in sessions {
        let id = key(&session.agent, &session.session_id);
        let relative = &lib.entries[&id].relative;
        assert!(file(&lib.root, relative, false).unwrap().is_file());
        rows.push(serde_json::json!({
            "agent":session.agent,"session_id":session.session_id,"path":relative,
        }));
    }
    let result = serde_json::json!({"root":lib.root,"documents":rows});
    fs::write(out.join("published.json"), serde_json::to_vec(&result).unwrap()).unwrap();
}

#[test]
fn reading_scope_includes_hidden_and_archived_but_removes_excluded_files() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().canonicalize().unwrap();
    let data = home.join("data");
    let mut app = engine(&data, &home);
    app.store.finish_first_run(1).unwrap();
    ensure_default(&data).unwrap();
    let hidden = dir(&home, "hidden");
    let excluded = dir(&home, "excluded");
    let visible = dir(&home, "visible");
    add(
        &mut app.store,
        &[("shown", &visible), ("hidden", &hidden), ("archived", &visible), ("removed", &excluded)],
    );
    app.sync().unwrap();
    let path = |session| super::target(&data, None, Some("claude-code"), Some(session)).unwrap();
    let removed = path("removed");
    app.store
        .set_archived(catch_store::FileKey { agent: "claude-code", path: "/archived.jsonl" }, true)
        .unwrap();
    app.store
        .edit_project(hidden.to_str().unwrap(), &ProjectEdit { hidden: true, ..Default::default() })
        .unwrap();
    assert_eq!(app.edit(|edit| edit.exclude_dir(&excluded)).unwrap().deleted, 1);
    app.reconcile_markdown().unwrap();
    for id in ["shown", "hidden", "archived"] {
        assert!(path(id).is_file());
    }
    assert!(!removed.exists());
    assert_eq!(load(&data).unwrap().unwrap().entries.len(), 3);
    let hits = crate::conversation_search::find_conversations(app.reader(), "prompt", 10).unwrap().found;
    assert_eq!(app.reader().left_out_conversations("prompt").unwrap(), 2);
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].hit.session.session_id, "shown");
}
