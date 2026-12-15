//! The fingerprint of a write's change that a reduced record keeps beside its markers (ADR-0016):
//! for each path the record wrote, each hunk's ranges, how many lines it added and removed, and
//! each line of its new side as whether the hunk added it and the xxh3 of its text without any
//! whitespace. Adapters add it when they reduce a record whose change `file_patches` reads, and
//! `catch file --lines` reads it once the session file no longer shows the change.

use catch_domain::{FingerprintHunk, FingerprintLine, PatchHunk, holds_secrets};
use serde_json::{Map, Value, json};
use xxhash_rust::xxh3::xxh3_64;

/// The member of a reduced record that holds its fingerprint, keyed by the path written.
pub const FINGERPRINT: &str = "$fingerprint";

/// What a fingerprint keeps of `line`: the xxh3-64 of its text without any whitespace, which is
/// how `--lines` compares lines when it ignores whitespace; none for a blank line.
pub fn loose_hash(line: &str) -> Option<u64> {
    let loose: String = line.split_whitespace().collect();
    (!loose.is_empty()).then(|| xxh3_64(loose.as_bytes()))
}

/// Puts into the reduced `record` the fingerprint of `patches`, the change the record held before
/// reduction, leaving out files that usually hold secrets. A member of that name the source wrote
/// itself is dropped, so that every fingerprint is one Catch computed.
pub fn set(record: &mut Map<String, Value>, patches: &[(String, Vec<PatchHunk>)]) {
    record.remove(FINGERPRINT);
    let paths: Map<String, Value> = patches
        .iter()
        .filter(|(path, _)| !holds_secrets(path))
        .map(|(path, hunks)| (path.clone(), hunks.iter().map(hunk_json).collect()))
        .collect();
    if !paths.is_empty() {
        record.insert(FINGERPRINT.to_owned(), Value::Object(paths));
    }
}

/// `{"old": [start, lines], "new": [start, lines], "added": n, "removed": n, "lines": [..]}`, each
/// line `+` or a space for added or kept, followed by its hash in hex unless it is blank.
fn hunk_json(hunk: &PatchHunk) -> Value {
    let (mut added, mut removed) = (0u32, 0u32);
    let mut lines = Vec::new();
    for line in &hunk.lines {
        let (sign, text) = if let Some(text) = line.strip_prefix('+') {
            added += 1;
            ('+', text)
        } else if let Some(text) = line.strip_prefix(' ') {
            (' ', text)
        } else {
            removed += 1;
            continue;
        };
        lines.push(match loose_hash(text) {
            Some(hash) => format!("{sign}{hash:016x}"),
            None => sign.to_string(),
        });
    }
    json!({
        "old": [hunk.old_start, hunk.old_lines],
        "new": [hunk.new_start, hunk.new_lines],
        "added": added,
        "removed": removed,
        "lines": lines,
    })
}

/// The fingerprint a reduced record keeps of each path it wrote. A path whose fingerprint is not
/// one `set` writes gives none.
pub fn read(record: &str) -> Vec<(String, Vec<FingerprintHunk>)> {
    let Ok(Value::Object(mut record)) = serde_json::from_str::<Value>(record) else { return Vec::new() };
    let Some(Value::Object(paths)) = record.remove(FINGERPRINT) else { return Vec::new() };
    paths
        .into_iter()
        .filter_map(|(path, hunks)| {
            let hunks = hunks.as_array()?.iter().map(read_hunk).collect::<Option<Vec<_>>>()?;
            Some((path, hunks))
        })
        .collect()
}

fn read_hunk(value: &Value) -> Option<FingerprintHunk> {
    let number = |value: &Value| value.as_u64().and_then(|n| u32::try_from(n).ok());
    let range = |key: &str| match value.get(key)?.as_array()?.as_slice() {
        [start, lines] => Some((number(start)?, number(lines)?)),
        _ => None,
    };
    let ((old_start, old_lines), (new_start, new_lines)) = (range("old")?, range("new")?);
    let (added, removed) = (number(value.get("added")?)?, number(value.get("removed")?)?);
    let lines = value.get("lines")?.as_array()?.iter().map(read_line).collect::<Option<Vec<_>>>()?;
    let added_lines = lines.iter().filter(|line| line.added).count();
    (lines.len() == new_lines as usize && added_lines == added as usize).then_some(FingerprintHunk {
        old_start,
        old_lines,
        new_start,
        new_lines,
        added,
        removed,
        lines,
    })
}

fn read_line(value: &Value) -> Option<FingerprintLine> {
    let line = value.as_str()?;
    let (sign, hash) = (line.get(..1)?, line.get(1..)?);
    let added = match sign {
        "+" => true,
        " " => false,
        _ => return None,
    };
    let hash = match hash {
        "" => None,
        hex if hex.len() == 16 && hex.bytes().all(|byte| byte.is_ascii_hexdigit()) => {
            Some(u64::from_str_radix(hex, 16).ok()?)
        }
        _ => return None,
    };
    Some(FingerprintLine { added, hash })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn patch(path: &str, new_start: u32, lines: &[&str]) -> (String, Vec<PatchHunk>) {
        let hunk = crate::patch::hunk(
            (new_start, u32::try_from(lines.iter().filter(|l| !l.starts_with('+')).count()).unwrap()),
            (new_start, u32::try_from(lines.iter().filter(|l| !l.starts_with('-')).count()).unwrap()),
            lines.iter().copied(),
        );
        (path.to_owned(), vec![hunk.unwrap()])
    }

    #[test]
    fn a_fingerprint_keeps_ranges_counts_and_each_new_line_without_its_text() {
        let mut record = Map::new();
        let change = patch("/w/a.rs", 3, &[" fn a() {", "-    old();", "+    new( 1 );", "+", " }"]);
        set(&mut record, &[change]);
        let text = serde_json::to_string(&record).unwrap();
        assert!(!text.contains("new(") && !text.contains("old()"), "{text}");
        let read = read(&text);
        assert_eq!(read.len(), 1);
        let (path, hunks) = &read[0];
        assert_eq!(path, "/w/a.rs");
        let hunk = &hunks[0];
        assert_eq!((hunk.old_start, hunk.old_lines, hunk.new_start, hunk.new_lines), (3, 3, 3, 4));
        assert_eq!((hunk.added, hunk.removed), (2, 1));
        let added: Vec<bool> = hunk.lines.iter().map(|line| line.added).collect();
        assert_eq!(added, [false, true, true, false]);
        // Whitespace is not part of the hash, and a blank line has none.
        assert_eq!(hunk.lines[1].hash, loose_hash("new(1);"));
        assert_eq!(hunk.lines[2].hash, None);
    }

    #[test]
    fn files_that_usually_hold_secrets_and_a_sources_own_member_keep_no_fingerprint() {
        let mut record = Map::new();
        record.insert(FINGERPRINT.to_owned(), json!({ "/w/a.rs": [] }));
        set(&mut record, &[patch("/w/.env", 1, &["+API_KEY=secret"])]);
        assert!(record.get(FINGERPRINT).is_none());

        // A path whose fingerprint does not add up gives none.
        let forged = json!({ FINGERPRINT: { "/w/a.rs": [
            { "old": [1, 0], "new": [1, 2], "added": 1, "removed": 0, "lines": ["+0123456789abcdef"] }
        ] } });
        assert!(read(&forged.to_string()).is_empty());
    }
}
