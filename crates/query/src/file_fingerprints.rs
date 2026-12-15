//! What the archive keeps of the changes of writes whose change cannot be read from their session
//! file, so that `--lines` can still tell which lines they added and `--diff` where they changed
//! the file (ADR-0016).

use std::collections::{BTreeSet, HashMap};

use catch_domain::{
    AgentId, FileHistory, FingerprintHunk, HunkRange, MarkedHunk, RecordedChange, WriteRecord,
};
use catch_source::{SourceAdapter, marker_hash_of};
use catch_store::{FileKey, Reader};

/// What the archive keeps of one write's change.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Fingerprint {
    /// The fingerprint Catch keeps of it.
    Kept(Vec<FingerprintHunk>),
    /// The marker the archive keeps of each of its lines, for a write that keeps no fingerprint:
    /// one archived before fingerprints or to a file that usually holds secrets. They serve as
    /// fingerprints of the exact text.
    Markers(Vec<MarkedHunk>),
}

/// Each write's fingerprint, by its agent and record.
pub type Fingerprints = HashMap<(AgentId, WriteRecord), Fingerprint>;

impl Fingerprint {
    /// Where each of its hunks was and how many lines it added and removed.
    fn ranges(&self) -> Vec<HunkRange> {
        match self {
            Self::Kept(hunks) => hunks.iter().map(kept_range).collect(),
            Self::Markers(hunks) => hunks.iter().map(marked_range).collect(),
        }
    }
}

pub(crate) fn kept_range(hunk: &FingerprintHunk) -> HunkRange {
    HunkRange {
        old_start: hunk.old_start,
        old_lines: hunk.old_lines,
        new_start: hunk.new_start,
        new_lines: hunk.new_lines,
        added: hunk.added,
        removed: hunk.removed,
    }
}

/// A marked hunk's counts follow from its sides: each of its lines is one it kept, which both
/// sides count, or one it added or removed, which only one side counts.
pub(crate) fn marked_range(hunk: &MarkedHunk) -> HunkRange {
    let lines = hunk.lines.iter().filter(|hash| is_line(**hash)).count();
    let lines = u32::try_from(lines).unwrap_or(u32::MAX);
    HunkRange {
        old_start: hunk.old_start,
        old_lines: hunk.old_lines,
        new_start: hunk.new_start,
        new_lines: hunk.new_lines,
        added: lines.saturating_sub(hunk.old_lines),
        removed: lines.saturating_sub(hunk.new_lines),
    }
}

/// Whether a marker is of a line of the change rather than of the note that a side of the file
/// ends without a newline, which unified diffs write as a line of its own.
pub(crate) fn is_line(marker: u64) -> bool {
    marker != marker_hash_of("\\ No newline at end of file")
}

/// Gives each write in `history` whose change was read and could not be shown the ranges and counts
/// of its hunks that the archive keeps (`read_fingerprints`).
pub fn read_ranges(
    reader: &Reader,
    adapters: &[SourceAdapter],
    history: &mut FileHistory,
) -> catch_store::Result<()> {
    let fingerprints = read_fingerprints(reader, adapters, history)?;
    let files = std::iter::once(&mut history.file).chain(&mut history.other_worktrees);
    for conversation in files.flat_map(|file| &mut file.conversations) {
        for write in &mut conversation.writes {
            if write.recorded.as_ref().is_some_and(|change| !matches!(change, RecordedChange::Patch(_))) {
                let fingerprint = fingerprints.get(&(conversation.agent.clone(), write.record.clone()));
                write.ranges = fingerprint.map(Fingerprint::ranges);
            }
        }
    }
    Ok(())
}

/// The fingerprint of each write in `history` whose change was not read from its session file
/// (`file_changes::read_changes`), from its archived record: the one Catch keeps, or else the
/// marker of each line its agent's archive keeps. A write that keeps no fingerprint, by an agent
/// whose archive keeps no such markers, has none.
pub fn read_fingerprints(
    reader: &Reader,
    adapters: &[SourceAdapter],
    history: &FileHistory,
) -> catch_store::Result<Fingerprints> {
    let files = std::iter::once(&history.file).chain(&history.other_worktrees);
    let mut wanted: HashMap<(&AgentId, &str), Vec<&WriteRecord>> = HashMap::new();
    for conversation in files.flat_map(|file| &file.conversations) {
        for write in &conversation.writes {
            if !matches!(write.recorded, Some(RecordedChange::Patch(_))) {
                wanted.entry((&conversation.agent, &write.record.source)).or_default().push(&write.record);
            }
        }
    }
    let mut fingerprints = Fingerprints::new();
    for ((agent, source), records) in wanted {
        let seqs: BTreeSet<u64> =
            records.iter().filter_map(|record| u64::try_from(record.seq).ok()).collect();
        let archived = reader.archived_records(FileKey { agent: agent.as_str(), path: source }, &seqs)?;
        let adapter = adapters.iter().find(|adapter| adapter.id == *agent);
        for record in records {
            let Some(text) = u64::try_from(record.seq).ok().and_then(|seq| archived.get(&seq)) else {
                continue;
            };
            let kept =
                catch_source::fingerprint::read(text).into_iter().find(|(path, _)| *path == record.path);
            let fingerprint = match kept {
                Some((_, hunks)) => Fingerprint::Kept(hunks),
                None => {
                    let markers = adapter.map(|adapter| adapter.parser.archived_line_markers(text));
                    match markers.into_iter().flatten().find(|(path, _)| *path == record.path) {
                        Some((_, hunks)) => Fingerprint::Markers(hunks),
                        None => continue,
                    }
                }
            };
            fingerprints.insert((agent.clone(), record.clone()), fingerprint);
        }
    }
    Ok(fingerprints)
}
