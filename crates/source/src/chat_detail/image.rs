use std::collections::HashMap;

use catch_domain::{ChatDetailText, ChatDetailView, ChatImageProblem};
use serde_json::value::RawValue;

use crate::history::MAX_RECORD_BYTES as MAX_DETAIL;

pub(super) fn project(raw: &str) -> ChatDetailView {
    // Preserve the UI's UTF-16 bound; ASCII image payloads take the byte-length fast path.
    if raw.len() > MAX_DETAIL && raw.encode_utf16().count() > MAX_DETAIL {
        return ChatDetailView::InvalidImage { reason: ChatImageProblem::TooLarge };
    }
    parse(raw).unwrap_or(ChatDetailView::InvalidImage { reason: ChatImageProblem::Invalid })
}

fn parse(raw: &str) -> Option<ChatDetailView> {
    // A map preserves JSON.parse's last-value-wins rule, including escaped field names.
    let fields: HashMap<String, &RawValue> = serde_json::from_str(raw).ok()?;
    let mime_type: String = serde_json::from_str(fields.get("mimeType")?.get()).ok()?;
    if !matches!(mime_type.as_str(), "image/png" | "image/jpeg" | "image/webp" | "image/gif") {
        return None;
    }
    let source = fields.get("data")?.get();
    let data = match serde_json::from_str::<&str>(source) {
        Ok(data) => {
            if !base64(data) {
                return None;
            }
            let start = source.as_ptr() as usize - raw.as_ptr() as usize + 1;
            let start_utf16 = raw[..start].encode_utf16().count() as u32;
            ChatDetailText::Slice { start_utf16, end_utf16: start_utf16 + data.len() as u32 }
        }
        Err(_) => {
            let text: String = serde_json::from_str(source).ok()?;
            if !base64(&text) {
                return None;
            }
            ChatDetailText::Owned { text }
        }
    };
    Some(ChatDetailView::Image { mime_type, data })
}

fn base64(data: &str) -> bool {
    // Match the existing presentation gate; the browser reports undecodable pixel data.
    let body = data.trim_end_matches('=');
    !body.is_empty()
        && data.len() - body.len() <= 2
        && body.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/'))
}

#[cfg(test)]
mod tests;
