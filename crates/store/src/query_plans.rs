//! Assert access paths, not full SQLite-version-specific explain output.

use rusqlite::{Connection, Params, params};

use crate::{Writer, archive, file_history, message_search, query_sql, search, write_sources};

fn explain(conn: &Connection, sql: &str, params: impl Params) -> Vec<String> {
    conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .unwrap()
        .query_map(params, |row| row.get(3))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

fn contains(plan: &[String], expected: &str) {
    assert!(plan.iter().any(|line| line.contains(expected)), "missing {expected}: {plan:#?}");
}

#[test]
fn scoped_session_lists_seek_existing_indexes() {
    let dir = tempfile::tempdir().unwrap();
    let writer = Writer::open(dir.path()).unwrap();
    let project = explain(
        writer.conn(),
        &query_sql::sessions(Some("/work/app"), None),
        params!["/work/app", Option::<&str>::None, false, 50],
    );
    contains(&project, "SEARCH s USING INDEX session_by_project (project_id=?)");
    let agent = explain(
        writer.conn(),
        &query_sql::sessions(None, Some("claude-code")),
        params![Option::<&str>::None, "claude-code", false, 50],
    );
    contains(&agent, "SEARCH s USING INDEX sqlite_autoindex_session_1 (agent=?)");
    for plan in [&project, &agent] {
        contains(plan, "SEARCH w USING COVERING INDEX file_write_by_session");
        contains(plan, "SEARCH i USING COVERING INDEX image_prompt_by_session");
        assert!(!plan.iter().any(|line| line == "SCAN s"), "{plan:#?}");
    }
}

/// Each list scope, the global one included, pages over the matching sessions' keys and reads
/// texts and per-session counts only for the page: sorting whole rows to return a page spills
/// every matching session's texts to SQLite temp files, hundreds of MiB per read at 10k sessions.
#[test]
fn session_lists_read_summaries_only_for_the_page() {
    let dir = tempfile::tempdir().unwrap();
    let writer = Writer::open(dir.path()).unwrap();
    for (project, agent) in [(None, None), (Some("/work/app"), None), (None, Some("claude-code"))] {
        let sql = query_sql::sessions(project, agent);
        // (id, parent, detail): a node's place in the tree says which rows it runs for.
        let plan: Vec<(i64, i64, String)> = writer
            .conn()
            .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
            .unwrap()
            .query_map(params![project, agent, false, 1], |row| Ok((row.get(0)?, row.get(1)?, row.get(3)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        let parent_of = |detail: &str| {
            plan.iter().find(|(_, _, line)| line.starts_with(detail)).map(|(_, parent, _)| *parent)
        };
        let top_level = |id: i64| plan.iter().any(|(node, parent, _)| *node == id && *parent == 0);
        assert_eq!(
            parent_of("SEARCH s USING INDEX sqlite_autoindex_session_1 (agent=? AND session_id=?)"),
            Some(0),
            "the page's rows are looked up after the limit: {plan:#?}"
        );
        let files_changed = parent_of("SEARCH w USING COVERING INDEX file_write_by_session").unwrap();
        assert!(top_level(files_changed), "files changed are counted for the page's rows only: {plan:#?}");
    }
}

#[test]
fn full_text_search_drives_indexed_message_and_session_lookups() {
    let dir = tempfile::tempdir().unwrap();
    let writer = Writer::open(dir.path()).unwrap();
    let prompts = explain(writer.conn(), &search::search_sql(), params!["report", 50]);
    let messages = explain(writer.conn(), &message_search::best_messages_sql(), params!["report"]);
    for plan in [prompts, messages] {
        // FTS5 calls its constrained virtual-table access a SCAN. M denotes the MATCH constraint;
        // the numbers before it are SQLite implementation details and deliberately not pinned.
        assert!(
            plan.iter().any(|line| line.contains("SCAN f VIRTUAL TABLE INDEX") && line.contains(":M")),
            "FTS MATCH was not used: {plan:#?}"
        );
        contains(&plan, "SEARCH m USING INTEGER PRIMARY KEY (rowid=?)");
        contains(&plan, "SEARCH s USING INDEX sqlite_autoindex_session_1 (agent=? AND session_id=?)");
        assert!(!plan.iter().any(|line| line == "SCAN m" || line == "SCAN s"), "{plan:#?}");
    }
}

#[test]
fn archive_cursor_reads_seek_one_file_version_in_sequence_order() {
    let dir = tempfile::tempdir().unwrap();
    let writer = Writer::open(dir.path()).unwrap();
    let plan = explain(writer.conn(), archive::RECORDS_SQL, params![1, 2, 100]);
    contains(&plan, "SEARCH block USING PRIMARY KEY (file_id=? AND version=?)");
    assert!(!plan.iter().any(|line| line.contains("TEMP B-TREE") || line == "SCAN block"), "{plan:#?}");
}

#[test]
fn recent_turn_window_seeks_the_conversation_for_both_boundary_and_messages() {
    let dir = tempfile::tempdir().unwrap();
    let writer = Writer::open(dir.path()).unwrap();
    let plan = explain(writer.conn(), query_sql::RECENT_TURNS, params!["claude-code", "s1", 20]);
    for alias in ["u", "m"] {
        contains(
            &plan,
            &format!(
                "SEARCH {alias} USING INDEX message_by_session (agent=? AND session_id=? AND sidechain=?)"
            ),
        );
    }
    assert!(!plan.iter().any(|line| line.contains("TEMP B-TREE")), "{plan:#?}");
}

#[test]
fn a_conversations_messages_and_a_hits_number_seek_the_conversation() {
    let dir = tempfile::tempdir().unwrap();
    let writer = Writer::open(dir.path()).unwrap();
    let thread = explain(writer.conn(), message_search::MAIN_THREAD, params!["claude-code", "s1"]);
    contains(&thread, "SEARCH m USING INDEX message_by_session (agent=? AND session_id=? AND sidechain=?)");
    let best = explain(writer.conn(), message_search::BEST_MESSAGE, params![1]);
    contains(&best, "SEARCH m USING INTEGER PRIMARY KEY (rowid=?)");
    assert!(
        best.iter().any(|line| line.starts_with("SEARCH n USING COVERING INDEX message_by_session")),
        "{best:#?}"
    );
    for plan in [thread, best] {
        assert!(!plan.iter().any(|line| line.contains("TEMP B-TREE")), "{plan:#?}");
    }
}

#[test]
fn optional_session_filters_preserve_unclassified_hidden_and_archived_semantics() {
    use crate::query::tests::{index, record};
    use catch_domain::{Event, FileRole, ParsedRecord, ProjectAssignment, ProjectEdit};

    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    for (id, at) in [("pending", 1), ("unclassified", 2), ("project", 3)] {
        let parsed =
            ParsedRecord { session_id: Some(id.into()), ..record(at, Event::Prompt { text: id.into() }) };
        index(&mut writer, &format!("/{id}.jsonl"), FileRole::Main, &[parsed]);
    }
    writer
        .set_projects(&[
            ("claude-code".into(), "unclassified".into(), ProjectAssignment::Unclassified),
            ("claude-code".into(), "project".into(), ProjectAssignment::Project { root: "/work/app".into() }),
        ])
        .unwrap();
    writer.edit_project("/work/app", &ProjectEdit { hidden: true, ..Default::default() }).unwrap();
    let reader = writer.reader();
    assert_eq!(reader.sessions(Some(""), None, false, 10).unwrap().total, 2);
    assert_eq!(reader.sessions(None, None, false, 10).unwrap().total, 2);
    assert_eq!(reader.sessions(Some("/work/app"), Some("claude-code"), false, 10).unwrap().total, 1);
    assert_eq!(reader.sessions(Some("/work/app"), Some("codex"), false, 10).unwrap().total, 0);
    writer.set_archived(crate::FileKey { agent: "claude-code", path: "/project.jsonl" }, true).unwrap();
    assert_eq!(writer.reader().sessions(Some("/work/app"), None, false, 10).unwrap().total, 0);
    assert_eq!(writer.reader().sessions(Some("/work/app"), None, true, 10).unwrap().total, 1);
}

#[test]
fn a_file_lookup_seeks_its_writes_and_moves_by_path() {
    let dir = tempfile::tempdir().unwrap();
    let writer = Writer::open(dir.path()).unwrap();
    let plan = explain(writer.conn(), &file_history::writes_sql(2), params!["/w/app/a.rs", "/w/App/a.rs"]);
    contains(&plan, "USING INDEX file_write_by_path (path=?)");
    contains(&plan, "USING INDEX message_by_session");
    contains(&plan, "USING INDEX file_move_by_from (from_path=?)");
    contains(&plan, "USING INDEX file_move_by_file (file_id=? AND seq=?)");
    contains(&plan, "SEARCH f USING INTEGER PRIMARY KEY (rowid=?)");
    let plan = explain(writer.conn(), crate::renames::CREATED_SQL, params!["/w/app/a.rs", 1]);
    contains(&plan, "USING INDEX file_write_by_path (path=? AND at<?)");
    contains(&plan, "USING INDEX file_move_by_file (file_id=? AND seq=?)");
}

#[test]
fn counting_writes_by_session_file_seeks_each_conversation_and_file() {
    let dir = tempfile::tempdir().unwrap();
    let writer = Writer::open(dir.path()).unwrap();
    let plan = explain(writer.conn(), &write_sources::write_sources_sql(), []);
    contains(&plan, "SEARCH s USING INDEX sqlite_autoindex_session_1 (agent=? AND session_id=?)");
    contains(&plan, "SEARCH f USING INTEGER PRIMARY KEY (rowid=?)");
}

#[test]
fn receipt_catch_up_seeks_new_receipts_and_exact_native_ids() {
    let dir = tempfile::tempdir().unwrap();
    let writer = Writer::open(dir.path()).unwrap();
    let plan = explain(writer.conn(), crate::input_receipts::RECONCILE_SQL, params![0, 1]);
    contains(&plan, "SEARCH r USING INTEGER PRIMARY KEY (rowid>?");
    contains(&plan, "SEARCH p USING INDEX input_provenance_native (<expr>=?)");
    assert!(!plan.iter().any(|line| line == "SCAN p" || line == "SCAN r"), "{plan:#?}");
}
