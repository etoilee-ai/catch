//! The changes Codex records when it applies a patch: an update keeps its unified
//! diff and an added file its content.

use catch_domain::PatchHunk;
use catch_source::patch::{created, unified_hunks};
use serde_json::{Map, Value};

use crate::parse::applied_changes;

/// The change to each file a record's applied patch changed, with the path the parser reports it
/// wrote: where an update moved the file to, or else the path it changed.
pub(crate) fn file_patches(record: &str) -> Vec<(String, Vec<PatchHunk>)> {
    match serde_json::from_str::<Value>(record) {
        Ok(Value::Object(record)) => of(&record),
        _ => Vec::new(),
    }
}

/// As [`file_patches`], for a record already parsed.
pub(crate) fn of(record: &Map<String, Value>) -> Vec<(String, Vec<PatchHunk>)> {
    let kind = record.get("type").and_then(Value::as_str);
    let (Some("event_msg"), Some(event)) = (kind, record.get("payload").and_then(Value::as_object)) else {
        return Vec::new();
    };
    let Some(changes) = applied_changes(event).and_then(Value::as_object) else { return Vec::new() };
    changes
        .iter()
        .filter_map(|(path, change)| {
            let hunks = match change["type"].as_str()? {
                "add" => created(change["content"].as_str()?),
                "update" => unified_hunks(change["unified_diff"].as_str()?)?,
                _ => return None,
            };
            Some((change["move_path"].as_str().unwrap_or(path).to_owned(), hunks))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn applied(payload: &Value) -> String {
        json!({ "type": "event_msg", "payload": payload }).to_string()
    }

    #[test]
    fn an_applied_patch_keeps_each_files_change_where_it_wrote_it() {
        let record = applied(&json!({ "type": "patch_apply_end", "success": true, "changes": {
            "/w/a.rs": { "type": "update", "move_path": null, "unified_diff": "@@ -2 +2 @@\n-old\n+new\n" },
            "/w/b.rs": { "type": "update", "move_path": "/w/c.rs", "unified_diff": "" },
            "/w/n.py": { "type": "add", "content": "NOTE = 1\n" },
            "/w/d.rs": { "type": "delete" }
        } }));
        let mut patches = file_patches(&record);
        patches.sort_by(|a, b| a.0.cmp(&b.0));
        let paths: Vec<&str> = patches.iter().map(|(path, _)| path.as_str()).collect();
        assert_eq!(paths, ["/w/a.rs", "/w/c.rs", "/w/n.py"]);
        assert_eq!(patches[0].1[0].lines, ["-old", "+new"]);
        assert!(patches[1].1.is_empty());
        assert_eq!(patches[2].1[0].lines, ["+NOTE = 1"]);

        let item = applied(&json!({ "type": "item_completed", "item": { "type": "FileChange",
            "status": "completed", "changes": { "/w/a.rs": { "type": "update", "unified_diff": "@@ -1 +1 @@\n-a\n+b\n" } } } }));
        assert_eq!(file_patches(&item)[0].1[0].lines, ["-a", "+b"]);
    }

    #[test]
    fn a_patch_that_failed_records_no_change() {
        let change = json!({ "/w/a.rs": { "type": "update", "unified_diff": "@@ -1 +1 @@\n-a\n+b\n" } });
        let failed = applied(&json!({ "type": "patch_apply_end", "success": false, "changes": change }));
        assert!(file_patches(&failed).is_empty());
        let declined = applied(&json!({ "type": "item_completed", "item": { "type": "FileChange",
            "status": "declined", "changes": change } }));
        assert!(file_patches(&declined).is_empty());
    }
}
