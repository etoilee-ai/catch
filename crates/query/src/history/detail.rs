use std::io::Read;
use std::path::Path;

use catch_domain::HistoryIssue;
use catch_source::{SourceAdapter, open_jsonl_at};
use catch_store::Reader;

use super::HistoryError;
use super::scope::history_scope;
use super::source::{checksum, original_header};
use catch_source::history::MAX_RECORD_BYTES;

pub fn detail(
    adapters: &[SourceAdapter],
    reader: &Reader,
    agent: &str,
    session_id: &str,
    entry: &str,
) -> Result<catch_domain::ChatDetail, HistoryError> {
    detail_scoped(adapters, reader, agent, session_id, entry, None)
}

pub fn detail_scoped(
    adapters: &[SourceAdapter],
    reader: &Reader,
    agent: &str,
    session_id: &str,
    entry: &str,
    branch_id: Option<&str>,
) -> Result<catch_domain::ChatDetail, HistoryError> {
    let unavailable = || HistoryError::Unavailable(HistoryIssue::OutputChanged);
    let parts: Vec<_> = entry.splitn(8, '/').collect();
    if parts.len() != 8 || parts[0] != "source" {
        return Err(unavailable());
    }
    let adapter = adapters.iter().find(|a| a.id.as_str() == agent).ok_or_else(unavailable)?;
    let (files, branch) = if branch_id.is_some() {
        let scope = history_scope(reader, adapter, session_id, branch_id)?;
        (scope.files, scope.branch)
    } else {
        (reader.session_files(agent, session_id)?, None)
    };
    let file = files
        .into_iter()
        .find(|f| f.id.to_string() == parts[1] && f.version.to_string() == parts[2])
        .ok_or_else(unavailable)?;
    let offset: u64 = parts[3].parse().map_err(|_| unavailable())?;
    let length: u64 = parts[4].parse().map_err(|_| unavailable())?;
    if length > MAX_RECORD_BYTES as u64 {
        return Err(unavailable());
    }
    let path = adapter.reader.source_path(Path::new(&file.path)).map_err(|_| unavailable())?;
    if let Some(branch) = &branch {
        let header = original_header(&path).map_err(|_| unavailable())?;
        if !branch.matches_record(adapter, &header) {
            return Err(unavailable());
        }
    }
    let source = open_jsonl_at(&path, offset).map_err(|_| unavailable())?;
    let mut bytes = Vec::new();
    source.take(length).read_to_end(&mut bytes).map_err(|_| unavailable())?;
    let actual_length = bytes.len() as u64;
    let record = catch_source::decode_jsonl_record(bytes);
    if actual_length != length || checksum(&record) != parts[6] {
        return Err(unavailable());
    }
    if adapter.parser.parse(&record).session_id.as_deref().is_some_and(|id| id != session_id)
        || branch.as_ref().is_some_and(|branch| branch.conflicts_with(adapter, &record))
    {
        return Err(unavailable());
    }
    let id = format!("{}/{}", file.id, parts[5]);
    let items = if branch.is_some() {
        adapter.parser.history_branch_items(&record, &id, None)
    } else {
        adapter.parser.history(&record, &id)
    };
    items
        .into_iter()
        .find(|item| item.entry.id == parts[7])
        .and_then(|item| {
            item.detail.map(|raw| {
                catch_source::chat_detail::project(
                    raw,
                    item.entry.detail_format,
                    item.entry.terminal,
                    item.entry.kind == catch_domain::ChatKind::Image,
                )
            })
        })
        .ok_or_else(unavailable)
}

/// Bounding box of a history image's thumbnail: the transcript shows it at most 240 × 144 CSS
/// pixels, doubled for high-density screens. The original stays behind [`detail_scoped`].
const THUMBNAIL_WIDTH: u32 = 480;
const THUMBNAIL_HEIGHT: u32 = 288;

/// The same verified source read as [`detail_scoped`], with an image scaled down to its thumbnail.
pub fn image_preview_scoped(
    adapters: &[SourceAdapter],
    reader: &Reader,
    agent: &str,
    session_id: &str,
    entry: &str,
    branch_id: Option<&str>,
) -> Result<catch_domain::ChatDetail, HistoryError> {
    let detail = detail_scoped(adapters, reader, agent, session_id, entry, branch_id)?;
    let view = match &detail.view {
        catch_domain::ChatDetailView::Image { data, .. } => thumbnail(&detail.raw, data),
        catch_domain::ChatDetailView::InvalidImage { .. } => detail.view,
        _ => return Err(HistoryError::Unavailable(HistoryIssue::OutputChanged)),
    };
    Ok(catch_domain::ChatDetail { raw: String::new(), view, copy: catch_domain::ChatDetailText::Raw })
}

fn thumbnail(raw: &str, data: &catch_domain::ChatDetailText) -> catch_domain::ChatDetailView {
    use catch_domain::{ChatDetailText, ChatDetailView, ChatImageProblem};
    use catch_source::raster::{RasterIssue, thumbnail};
    let sliced;
    let encoded = match data {
        ChatDetailText::Owned { text } => Some(text.as_str()),
        // The image view slices its base64 out of the raw JSON in UTF-16 units.
        ChatDetailText::Slice { start_utf16, end_utf16 } => {
            let (start, end) = (*start_utf16 as usize, *end_utf16 as usize);
            if raw.is_ascii() {
                raw.get(start..end)
            } else {
                let units: Vec<u16> =
                    raw.encode_utf16().skip(start).take(end.saturating_sub(start)).collect();
                sliced = String::from_utf16(&units).ok();
                sliced.as_deref()
            }
        }
        _ => None,
    };
    match encoded
        .map_or(Err(RasterIssue::Malformed), |encoded| thumbnail(encoded, THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT))
    {
        Ok(text) => {
            ChatDetailView::Image { mime_type: "image/png".into(), data: ChatDetailText::Owned { text } }
        }
        Err(RasterIssue::TooLarge) => ChatDetailView::InvalidImage { reason: ChatImageProblem::TooLarge },
        Err(_) => ChatDetailView::InvalidImage { reason: ChatImageProblem::Invalid },
    }
}
