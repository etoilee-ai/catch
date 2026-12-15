//! The changes Claude Code's write tools record in their results: Write, Edit and
//! MultiEdit keep a `structuredPatch`, and a Write that creates a file keeps its `content`.

use catch_domain::{MarkedHunk, PatchHunk};
use catch_source::marker_hash;
use catch_source::patch::{created, hunk};
use serde_json::{Map, Value};

/// The change in a user record's tool result, with the path the parser reports it wrote.
pub(crate) fn file_patches(record: &str) -> Vec<(String, Vec<PatchHunk>)> {
    match serde_json::from_str::<Value>(record) {
        Ok(Value::Object(record)) => of(&record),
        _ => Vec::new(),
    }
}

/// As [`file_patches`], for a record already parsed.
pub(crate) fn of(record: &Map<String, Value>) -> Vec<(String, Vec<PatchHunk>)> {
    let (Some("user"), Some(result)) =
        (record.get("type").and_then(Value::as_str), record.get("toolUseResult"))
    else {
        return Vec::new();
    };
    let Some(path) = result["filePath"].as_str() else { return Vec::new() };
    let hunks = match result["type"].as_str() {
        Some("create") => result["content"].as_str().map(created),
        Some("update") | None => result["structuredPatch"]
            .as_array()
            .and_then(|hunks| hunks.iter().map(structured_hunk).collect::<Option<Vec<_>>>()),
        Some(_) => None,
    };
    hunks.map(|hunks| vec![(path.to_owned(), hunks)]).unwrap_or_default()
}

/// The marker the archive keeps of each line of an edit's `structuredPatch` in an archived user
/// record, with the path the parser reports it wrote (ADR-0016 §5). A created file's content is
/// kept as one marker, which tells no line.
pub(crate) fn archived_markers(record: &str) -> Vec<(String, Vec<MarkedHunk>)> {
    let Ok(Value::Object(record)) = serde_json::from_str::<Value>(record) else { return Vec::new() };
    let (Some("user"), Some(result)) =
        (record.get("type").and_then(Value::as_str), record.get("toolUseResult"))
    else {
        return Vec::new();
    };
    let (Some(path), Some("update") | None) = (result["filePath"].as_str(), result["type"].as_str()) else {
        return Vec::new();
    };
    let hunks = result["structuredPatch"].as_array().and_then(|hunks| {
        hunks
            .iter()
            .map(|value| {
                let lines = value["lines"].as_array()?.iter().map(marker_hash).collect::<Option<Vec<_>>>()?;
                let number = |key: &str| value[key].as_u64().and_then(|n| u32::try_from(n).ok());
                Some(MarkedHunk {
                    old_start: number("oldStart")?,
                    old_lines: number("oldLines")?,
                    new_start: number("newStart")?,
                    new_lines: number("newLines")?,
                    lines,
                })
            })
            .collect::<Option<Vec<_>>>()
    });
    hunks.filter(|hunks| !hunks.is_empty()).map(|hunks| vec![(path.to_owned(), hunks)]).unwrap_or_default()
}

fn structured_hunk(value: &Value) -> Option<PatchHunk> {
    let number = |key: &str| value[key].as_u64().and_then(|n| u32::try_from(n).ok());
    let lines = value["lines"].as_array()?.iter().map(Value::as_str).collect::<Option<Vec<_>>>()?;
    hunk((number("oldStart")?, number("oldLines")?), (number("newStart")?, number("newLines")?), lines)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn result(tool_use_result: &Value) -> String {
        json!({ "type": "user", "toolUseResult": tool_use_result }).to_string()
    }

    #[test]
    fn an_edit_keeps_its_structured_patch_and_a_created_file_its_content() {
        let edit = result(&json!({ "filePath": "/w/a.rs", "structuredPatch": [
            { "oldStart": 3, "oldLines": 2, "newStart": 3, "newLines": 2, "lines": [" keep", "-old", "+new"] }
        ] }));
        let patches = file_patches(&edit);
        assert_eq!(patches[0].0, "/w/a.rs");
        assert_eq!(patches[0].1[0].lines, [" keep", "-old", "+new"]);

        let created = result(
            &json!({ "type": "create", "filePath": "/w/b.md", "content": "# B\n", "structuredPatch": [] }),
        );
        assert_eq!(file_patches(&created)[0].1[0].lines, ["+# B"]);
    }

    #[test]
    fn an_archived_edit_keeps_a_marker_of_each_line_and_a_created_file_none() {
        let edit = result(&json!({ "type": "update", "filePath": "/w/a.rs", "structuredPatch": [
            { "oldStart": 3, "oldLines": 2, "newStart": 3, "newLines": 2, "lines": [" keep", "-old", "+new"] }
        ] }));
        // Only an archived record holds markers; its fingerprint plays no part in them.
        assert!(archived_markers(&edit).is_empty());
        let mut archived: Value = serde_json::from_str(&crate::archive_record(&edit)).unwrap();
        archived.as_object_mut().unwrap().remove(catch_source::fingerprint::FINGERPRINT);
        let markers = archived_markers(&archived.to_string());
        assert_eq!(markers[0].0, "/w/a.rs");
        let hunk = &markers[0].1[0];
        assert_eq!((hunk.old_start, hunk.old_lines, hunk.new_start, hunk.new_lines), (3, 2, 3, 2));
        let hashes: Vec<u64> =
            [" keep", "-old", "+new"].into_iter().map(catch_source::marker_hash_of).collect();
        assert_eq!(hunk.lines, hashes);

        // A file that usually holds secrets keeps no fingerprint, but its markers stay.
        let secret = edit.replace("/w/a.rs", "/w/.env");
        assert_eq!(archived_markers(&crate::archive_record(&secret))[0].1[0].lines, hashes);

        let created = result(
            &json!({ "type": "create", "filePath": "/w/b.md", "content": "# B\n", "structuredPatch": [] }),
        );
        assert!(archived_markers(&crate::archive_record(&created)).is_empty());
    }

    #[test]
    fn a_result_that_is_not_a_recorded_change_gives_none() {
        let mismatched = result(&json!({ "filePath": "/w/a.rs", "structuredPatch": [
            { "oldStart": 1, "oldLines": 5, "newStart": 1, "newLines": 1, "lines": ["+new"] }
        ] }));
        assert!(file_patches(&mismatched).is_empty());
        assert!(file_patches(&result(&json!({ "filePath": "/w/a.rs" }))).is_empty());
        let assistant =
            json!({ "type": "assistant", "toolUseResult": { "filePath": "/w/a.rs", "structuredPatch": [] } });
        assert!(file_patches(&assistant.to_string()).is_empty());
    }
}
