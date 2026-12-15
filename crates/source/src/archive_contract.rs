//! Shared assertions for adapter archive tests.

use serde_json::{Value, json};

use crate::fingerprint::{self, FINGERPRINT};

/// String payloads may become markers (or reduced strings); every other node must survive.
/// In particular, a marker must not stand in for a whole source object or array. A record may
/// also gain the fingerprint Catch computes of its change, which replaces any member of that name
/// the source wrote (ADR-0016 §1).
pub fn assert_archive_structure(original: &Value, archived: &Value) {
    let (mut original, mut archived) = (original.clone(), archived.clone());
    if let (Value::Object(before), Value::Object(after)) = (&mut original, &mut archived) {
        before.remove(FINGERPRINT);
        if let Some(kept) = after.remove(FINGERPRINT) {
            let record = json!({ FINGERPRINT: kept }).to_string();
            assert!(!fingerprint::read(&record).is_empty(), "a fingerprint Catch reads: {kept}");
        }
    }
    same_structure(&original, &archived);
}

fn same_structure(original: &Value, archived: &Value) {
    match (original, archived) {
        (Value::String(_), Value::String(_)) => {}
        (Value::String(_), marker) => {
            let mut cut = original.clone();
            crate::cap_string(&mut cut, 0);
            assert!(
                marker == &crate::stripped(original) || marker == &cut,
                "string marker must describe its source: {marker}"
            );
        }
        (Value::Array(before), Value::Array(after)) => {
            assert_eq!(before.len(), after.len(), "array length changed");
            for (before, after) in before.iter().zip(after) {
                same_structure(before, after);
            }
        }
        (Value::Object(before), Value::Object(after)) => {
            assert_eq!(before.len(), after.len(), "object keys changed: {original}");
            for (key, before) in before {
                same_structure(before, after.get(key).unwrap_or_else(|| panic!("lost key {key}")));
            }
        }
        _ => assert_eq!(original, archived, "non-string value changed"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_string_markers_but_rejects_lost_containers_and_scalars() {
        let raw = json!({"items":[{"body":"private", "n":2, "ok":true}], "empty":null});
        let mut reduced = raw.clone();
        reduced["items"][0]["body"] = crate::stripped(&json!("private"));
        assert_archive_structure(&raw, &reduced);
        let mut cut = json!("private");
        crate::cap_string(&mut cut, 0);
        reduced["items"][0]["body"] = cut;
        assert_archive_structure(&raw, &reduced);
        for wrong in [
            crate::stripped(&raw),
            json!({"items": crate::stripped(&raw["items"]), "empty":null}),
            json!({"items":[], "empty":null}),
            json!({"items":[{"body":"private", "n":3, "ok":true}], "empty":null}),
        ] {
            assert!(std::panic::catch_unwind(|| assert_archive_structure(&raw, &wrong)).is_err());
        }
    }
}
