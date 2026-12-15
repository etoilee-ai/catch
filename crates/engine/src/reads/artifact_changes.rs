//! The history list is cheap. Only its open panel reads the visible writes' original patches.
use catch_domain::{ArtifactChange, RecordedChange};
use catch_query::artifact_history::RecentWrites;
use catch_source::SourceAdapter;

const MAX_LINES: usize = 160;
const MAX_BYTES: usize = 32 * 1024;

pub(crate) fn previews(adapters: &[SourceAdapter], recent: RecentWrites) -> Vec<ArtifactChange> {
    let records = recent.writes.iter().map(|(write, record)| (&write.agent, record));
    let mut changes = catch_query::file_changes::changes_for(adapters, records, excerpt);
    recent
        .writes
        .into_iter()
        .filter_map(|(write, record)| {
            let preview = changes.remove(&(write.agent, record))??;
            Some(ArtifactChange {
                record_id: write.record_id,
                path: write.path,
                added: preview.added,
                removed: preview.removed,
                hunks: preview.hunks,
                truncated: preview.truncated,
                masked: preview.masked,
            })
        })
        .collect()
}

#[derive(Default)]
struct Excerpt {
    added: u32,
    removed: u32,
    hunks: Vec<Vec<String>>,
    truncated: bool,
    masked: bool,
}

fn excerpt(change: RecordedChange) -> Option<Excerpt> {
    // Mask the whole patch before taking a prefix: secrets can span several lines.
    let mut change = Some(change);
    let masked = crate::file_history::mask_change(&mut change) > 0;
    let RecordedChange::Patch(hunks) = change? else { return None };
    let mut result = Excerpt { masked, ..Excerpt::default() };
    let mut remaining = MAX_BYTES;
    let mut rows = MAX_LINES;
    for hunk in hunks {
        let mut lines = Vec::new();
        for mut line in hunk.lines {
            if line.starts_with('+') {
                result.added += 1;
            }
            if line.starts_with('-') {
                result.removed += 1;
            }
            if rows == 0 || remaining == 0 {
                result.truncated = true;
                continue;
            }
            if line.len() > remaining {
                line.truncate(line.floor_char_boundary(remaining));
                result.truncated = true;
                remaining = 0;
            } else {
                remaining -= line.len();
            }
            rows -= 1;
            lines.push(line);
        }
        if !lines.is_empty() {
            result.hunks.push(lines);
        }
    }
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use catch_domain::PatchHunk;

    fn patch(lines: Vec<String>) -> RecordedChange {
        RecordedChange::Patch(vec![PatchHunk {
            old_start: 1,
            old_lines: 1,
            new_start: 1,
            new_lines: 1,
            lines,
        }])
    }

    #[test]
    fn masks_before_clipping_and_counts_changes_beyond_the_preview() {
        let mut lines = vec![format!("-token = \"ghp_{}\"", "a".repeat(36)), " context".into()];
        lines.extend(vec!["+new".to_owned(); MAX_LINES]);
        let sample = excerpt(patch(lines)).unwrap();
        assert!(sample.masked && sample.truncated);
        assert!(!sample.hunks[0][0].contains("ghp_"));
        assert_eq!(sample.hunks[0].len(), MAX_LINES);
        assert_eq!((sample.added, sample.removed), (MAX_LINES as u32, 1));
    }

    #[test]
    fn clips_long_unicode_lines_and_never_invents_a_patch_for_missing_sources() {
        let sample = excerpt(patch(vec![format!("+{}", "é".repeat(MAX_BYTES)), "-old".into()])).unwrap();
        assert!(sample.truncated);
        assert_eq!(sample.hunks[0].len(), 1);
        assert_eq!(sample.hunks[0][0].len(), MAX_BYTES - 1);
        assert_eq!(sample.removed, 1);
        assert!(excerpt(RecordedChange::SourceMissing).is_none());
        assert!(excerpt(RecordedChange::NotRecorded).is_none());
    }
}
