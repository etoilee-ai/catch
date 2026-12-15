//! Archives written by earlier reductions stay as they are; only `PARSE_VERSION` parses them again.
//! `archived/strip-<n>.jsonl` holds records produced by that `STRIP_VERSION` on main from
//! constructed input, so the parse-versions check also sees records no current reduction writes.

use std::path::Path;

use serde_json::{Value, json};

#[test]
fn earlier_archives() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/archived");
    let mut files: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|entry| entry.unwrap().path()).collect();
    files.sort();
    for path in files {
        let name = path.file_name().unwrap().to_str().unwrap().to_owned();
        let records: Vec<Value> = std::fs::read_to_string(&path)
            .unwrap()
            .lines()
            .map(|record| {
                let parsed = catch_adapter_claude_code::parse_record(record);
                json!({
                    "archived": serde_json::from_str::<Value>(record).unwrap(),
                    "events": parsed.events,
                    "session": parsed.session_id,
                    "at": parsed.at,
                    "cwd": parsed.cwd,
                    "git_branch": parsed.git_branch,
                    "agent_version": parsed.agent_version,
                })
            })
            .collect();
        let mut summary = json!([{ "file": name, "records": records }]);
        summary.sort_all_objects();
        insta::assert_json_snapshot!(name.trim_end_matches(".jsonl").to_owned(), summary);
    }
}
