//! Reducing JSON records for the archive while keeping their shape.

use std::borrow::Cow;

use serde_json::{Value, json};
use xxhash_rust::xxh3::xxh3_64;

/// Key of the object that replaces removed content: `{"$stripped": {"len": .., "xxh3": ..}}`.
pub const STRIPPED: &str = "$stripped";
/// Key of the object that replaces a cut string: `{"$cut": {"len": .., "xxh3": .., "head": ..}}`.
pub const CUT: &str = "$cut";
/// Longest whitelisted string some fields keep whole; see [`cap_string`].
pub const MAX_STRING: usize = 2048;
/// Bytes of a cut string that are kept, so a person can still recognise it.
const CUT_HEAD: usize = 256;
/// ACP enables serde_json's preserve_order feature for the whole build. Archive hashes must
/// stay independent of that Cargo feature and of a source object's property order.
pub fn canonical_json(value: &Value) -> String {
    let mut canonical = value.clone();
    canonical.sort_all_objects();
    canonical.to_string()
}

/// The placeholder for content the archive does not keep: its length in bytes and its hash.
pub fn stripped(value: &Value) -> Value {
    let bytes = match value {
        Value::String(text) => Cow::Borrowed(text.as_bytes()),
        other => Cow::Owned(canonical_json(other).into_bytes()),
    };
    json!({ STRIPPED: { "len": bytes.len(), "xxh3": format!("{:016x}", xxh3_64(&bytes)) } })
}

/// The hash a `$stripped` marker keeps of `text`.
pub fn marker_hash_of(text: &str) -> u64 {
    xxh3_64(text.as_bytes())
}

/// The hash a `$stripped` marker the reducers emit keeps of what it replaced; none for anything
/// else.
pub fn marker_hash(value: &Value) -> Option<u64> {
    archive_marker_len(value)?;
    u64::from_str_radix(value.get(STRIPPED)?.get("xxh3")?.as_str()?, 16).ok()
}

/// Replace a string longer than `max_bytes` with a `$cut` marker that keeps its first bytes.
/// Long commands are usually heredocs or inline scripts carrying file contents; their head is
/// enough to recognise and search them. Non-string values use the default strip rule.
pub fn cap_string(value: &mut Value, max_bytes: usize) {
    match value {
        Value::String(text) if text.len() > max_bytes => {
            let mut end = CUT_HEAD.min(text.len());
            while !text.is_char_boundary(end) {
                end -= 1;
            }
            let cut = json!({
                "len": text.len(),
                "xxh3": format!("{:016x}", xxh3_64(text.as_bytes())),
                "head": &text[..end],
            });
            *value = json!({ CUT: cut });
        }
        Value::String(_) => {}
        _ => strip_strings(value),
    }
}

/// A string, or the first bytes of one the archive cut, marked as cut.
pub fn text_or_cut_head(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        _ => value.get(CUT)?.get("head")?.as_str().map(|head| format!("{head}…")),
    }
}

/// Accept only complete markers the reducers emit, including the legacy cut-string format.
pub(crate) fn archive_marker_len(value: &Value) -> Option<u64> {
    let map = value.as_object().filter(|map| map.len() == 1)?;
    let (kind, marker) = map.iter().next()?;
    let marker = marker.as_object()?;
    let fields = match kind.as_str() {
        STRIPPED => 2,
        CUT if marker.get("head").is_some_and(Value::is_string) => 3,
        _ => return None,
    };
    let len = marker.get("len")?.as_u64()?;
    let hash = marker.get("xxh3")?.as_str()?;
    (marker.len() == fields && hash.len() == 16 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .then_some(len)
}

/// Strip raw string leaves without discarding structure, including marker-shaped source data.
/// Hashes are unsalted equality evidence, not encryption; low-entropy values can be guessed.
pub fn strip_strings(value: &mut Value) {
    match value {
        Value::String(_) => *value = stripped(value),
        Value::Array(items) => items.iter_mut().for_each(strip_strings),
        Value::Object(map) => map.values_mut().for_each(strip_strings),
        _ => {}
    }
}

/// Targeted legacy archive redaction must preserve hashes of bytes that are already gone.
/// Raw-source reduction must use strip_strings instead, so marker-shaped payloads cannot bypass it.
pub fn strip_archived_strings(value: &mut Value) {
    if value.get(STRIPPED).is_some() && archive_marker_len(value).is_some() {
        return;
    }
    match value {
        Value::Array(items) => items.iter_mut().for_each(strip_archived_strings),
        Value::Object(map) => map.values_mut().for_each(strip_archived_strings),
        _ => strip_strings(value),
    }
}

/// Whitelist only direct string fields. Containers never inherit permission from their key.
pub fn strip_strings_except(value: &mut Value, fields: &[&str]) {
    if let Value::Object(map) = value {
        for (key, value) in map {
            if !(fields.contains(&key.as_str()) && value.is_string()) {
                strip_strings(value);
            }
        }
    } else {
        strip_strings(value);
    }
}

/// Keep direct string elements of an explicitly allowed list; reduce unexpected nested data.
pub fn keep_string_list(value: &mut Value) {
    if let Value::Array(items) = value {
        for item in items.iter_mut().filter(|item| !item.is_string()) {
            strip_strings(item);
        }
    } else {
        strip_strings(value);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_strings_keep_a_char_safe_head_and_containers_are_stripped() {
        let mut short = json!("ok");
        cap_string(&mut short, 100);
        assert_eq!(short, "ok");
        let mut long = json!("字".repeat(300));
        cap_string(&mut long, 100);
        assert_eq!(long[CUT]["len"], 900);
        assert_eq!(long[CUT]["head"].as_str().unwrap().chars().count(), 85);
        assert_eq!(archive_marker_len(&long), Some(900));
        let mut nested = json!({ "text": "secret" });
        cap_string(&mut nested, 100);
        assert!(nested["text"][STRIPPED].is_object());
    }

    #[test]
    fn raw_defaults_strip_even_marker_shaped_data_and_archive_redaction_is_idempotent() {
        let raw = json!({"id":"keep", "future":{"id":"secret", "name":"secret", "n":2},
            "flags":[true, false, null], "marker":{"$stripped":{"len":16,"xxh3":"0123456789abcdef"}}, "fake":{"$stripped":{"len":1,"xxh3":"secret"}, "extra":"secret"}});
        let mut archived = raw.clone();
        strip_strings_except(&mut archived, &["id"]);
        assert_eq!(archived["id"], "keep");
        assert!(!archived.to_string().contains("secret"));
        assert_eq!(archived["future"]["n"], 2);
        assert_eq!(archived["flags"], raw["flags"]);
        assert!(archived["marker"]["$stripped"]["xxh3"][STRIPPED].is_object());
        strip_archived_strings(&mut archived);
        let once = archived.clone();
        strip_archived_strings(&mut archived);
        assert_eq!(archived, once);
    }
}
