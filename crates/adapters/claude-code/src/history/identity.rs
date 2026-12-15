//! Source locations remain physical; replay identity is bounded and independent of caption blocks.
use std::collections::HashMap;

use catch_domain::{ChatKind, HistoryItem};
use catch_source::{STRIPPED, marker_hash, marker_hash_of};
use serde_json::Value;

pub(super) fn tool_id(id: &str) -> String {
    if id.len() <= 128 {
        format!("tool/{id}")
    } else {
        // A separate namespace cannot collide with any short native ID, even one containing '/'.
        format!("tool-hash/{}:{:016x}", id.len(), marker_hash_of(id))
    }
}

pub(super) fn identify<D>(rows: &mut [HistoryItem<D>], value: &Value, id: &str) {
    let uuid = value["uuid"].as_str();
    // A canonical UUID is 36 bytes; malformed longer values must not multiply across image rows.
    let native = uuid
        .filter(|uuid| uuid.len() <= 36 && !uuid.trim().is_empty())
        .map(|uuid| format!("message/{}:{uuid}/", uuid.len()));
    let prefix = format!("{id}/");
    let mut images = HashMap::new();
    for row in rows {
        if matches!(row.entry.kind, ChatKind::User | ChatKind::Assistant) {
            row.entry.message_id = uuid.map(str::to_owned);
        }
        if let Some(native) = &native {
            let Some(suffix) = row.entry.id.strip_prefix(&prefix) else { continue };
            row.logical_id = Some(format!("{native}{suffix}"));
            if row.entry.kind == ChatKind::Image
                && let Some(revision) = image_source(value, suffix).and_then(image_revision)
            {
                let owner = row.entry.image.as_ref().and_then(|image| image.tool_id.as_deref()).unwrap_or("");
                let key = format!("{}:{:016x}/{revision}", owner.len(), marker_hash_of(owner));
                let occurrence = images.entry(key.clone()).or_insert(0usize);
                row.logical_id = Some(format!("{native}image/{key}/{occurrence}"));
                // Raw and reduced sources retain the same length/hash evidence for this body.
                row.entry.detail_revision = Some(revision);
                *occurrence += 1;
            }
            if let Some(image) = &mut row.entry.image {
                image.message_id = image.message_id.take().map(|owner| {
                    owner
                        .strip_prefix(&prefix)
                        .map_or_else(|| owner.clone(), |suffix| format!("{native}{suffix}"))
                });
                if image.tool_id.is_none() && image.message_id.is_none() {
                    // The native record owns its text slot even before any caption is recorded.
                    image.message_id = Some(format!("{native}0"));
                }
            }
        }
    }
}

fn image_source<'a>(value: &'a Value, suffix: &str) -> Option<&'a Value> {
    let content = if value["type"] == "attachment" {
        &value["attachment"]["prompt"]
    } else {
        &value["message"]["content"]
    };
    let parts: Vec<_> = suffix.split('/').collect();
    let source = match parts.as_slice() {
        ["image", block] => &content.get(block.parse::<usize>().ok()?)?["source"],
        ["tool-result", block, "image", image] => {
            &content.get(block.parse::<usize>().ok()?)?["content"].get(image.parse::<usize>().ok()?)?["source"]
        }
        _ => return None,
    };
    Some(source)
}

fn image_revision(source: &Value) -> Option<String> {
    Some(format!("image/{}/{}", field_identity(&source["media_type"])?, field_identity(&source["data"])?))
}

fn field_identity(value: &Value) -> Option<String> {
    let (len, hash) = if let Some(text) = value.as_str() {
        (text.len() as u64, marker_hash_of(text))
    } else {
        (value.get(STRIPPED)?.get("len")?.as_u64()?, marker_hash(value)?)
    };
    Some(format!("{len}:{hash:016x}"))
}
