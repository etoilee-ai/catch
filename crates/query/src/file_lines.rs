//! The writes whose recorded changes added selected lines of a file. The selection is
//! aligned with each hunk's lines as the hunk left the file, the lines it kept included, so that a
//! line counts as added by a write only within a run of matching lines that holds some content: a
//! lone `}` matches every change that closed a block. A write whose change cannot be read is
//! aligned the same way with the fingerprint the archive keeps of it, or else with the marker the
//! archive keeps of each of its lines (ADR-0016).

use std::cmp::Reverse;
use std::collections::{BTreeMap, HashMap, HashSet};

use catch_domain::{
    AgentId, FileChange, FileConversation, FileHistory, FileWrite, HunkRange, LineConversation, LineHistory,
    LineSelection, LineWrite, MarkedHunk, MatchedOn, PatchHunk, RecordedChange,
};
use catch_source::fingerprint::loose_hash;
use catch_source::marker_hash_of;

use crate::file_fingerprints::{Fingerprint, Fingerprints, is_line, kept_range, marked_range};

/// The most conversations listed, each in every worktree it wrote the file in: boilerplate matches
/// many, and selecting fewer or more distinctive lines tells them apart.
pub const LINE_CONVERSATIONS: usize = 10;

/// The writes in `history` whose changes, read or else fingerprinted in `fingerprints`, added
/// selected lines, with the hunks that added them when `with_hunks`: the hunks themselves when the
/// change was read, or else their ranges and counts.
pub fn added_lines(
    history: &FileHistory,
    fingerprints: &Fingerprints,
    selection: &LineSelection,
    with_hunks: bool,
) -> LineHistory {
    let selected: Vec<Text<'_>> = selection.lines.iter().map(|line| Text::of(line)).collect();
    let known = Known::of(&selected);
    let mut conversations = Vec::new();
    let mut unread = 0u32;
    let files = std::iter::once((None, &history.file))
        .chain(history.other_worktrees.iter().map(|other| (Some(&other.path), other)));
    for (worktree, file) in files {
        for conversation in &file.conversations {
            let mut writes = Vec::new();
            // The words shown with each write the store gave once, on the first write after them.
            let (mut said, mut shown) = (None, None);
            for write in &conversation.writes {
                said = write.prompt.clone().or(said);
                // A move away leaves a file elsewhere; it added nothing to the file here.
                if matches!(write.change, FileChange::MovedTo(_)) {
                    continue;
                }
                let fingerprint = fingerprints.get(&(conversation.agent.clone(), write.record.clone()));
                let Some(added) =
                    write_added(&selected, &known, selection.first, write.recorded.as_ref(), fingerprint)
                else {
                    unread += 1;
                    continue;
                };
                if added.lines.is_empty() {
                    continue;
                }
                // A write without a time has no words before it.
                let prompt = write.at.and(said.clone()).filter(|words| shown.as_ref() != Some(words));
                shown = prompt.clone().or(shown);
                let lines = |how: Match| -> Vec<u32> {
                    added
                        .lines
                        .iter()
                        .filter(|(_, m)| **m == how)
                        .map(|(i, _)| selection.number(*i))
                        .collect()
                };
                // A fingerprinted write shows why its change could not be read, having no hunk.
                let recorded = with_hunks
                    .then(|| {
                        added.hunks.clone().map(RecordedChange::Patch).or_else(|| write.recorded.clone())
                    })
                    .flatten();
                let ranges = with_hunks.then(|| added.ranges.clone()).flatten();
                writes.push(LineWrite {
                    write: FileWrite { prompt, recorded, ranges, ..write.clone() },
                    exact: lines(Match::Exact),
                    ignoring_whitespace: lines(Match::IgnoringWhitespace),
                    by_fingerprint: lines(Match::ByFingerprint),
                    matched_on: added.matched_on,
                });
            }
            if !writes.is_empty() {
                conversations.push(LineConversation {
                    worktree: worktree.cloned(),
                    conversation: FileConversation {
                        agent: conversation.agent.clone(),
                        session_id: conversation.session_id.clone(),
                        project_id: conversation.project_id.clone(),
                        title: conversation.title.clone(),
                        writes,
                    },
                });
            }
        }
    }
    let counted = selection.counted();
    let unmatched = counted
        .iter()
        .copied()
        .filter(|line| {
            let writes = conversations.iter().flat_map(|c| &c.conversation.writes);
            !writes.flat_map(added_by_write).any(|added| added == line)
        })
        .collect();
    conversations.sort_by_key(|c| Reverse(rank(c)));
    // A conversation that wrote the file in several worktrees is listed in each, and counted once.
    let mut listed: Vec<(AgentId, String)> = Vec::new();
    let mut left: HashSet<(AgentId, String)> = HashSet::new();
    conversations.retain(|found| {
        let id = (found.conversation.agent.clone(), found.conversation.session_id.clone());
        if listed.contains(&id) {
            true
        } else if listed.len() < LINE_CONVERSATIONS {
            listed.push(id);
            true
        } else {
            left.insert(id);
            false
        }
    });
    LineHistory {
        conversations,
        more: u32::try_from(left.len()).unwrap_or(u32::MAX),
        counted: u32::try_from(counted.len()).unwrap_or(u32::MAX),
        unmatched,
        unread,
        left_out: history.file.left_out,
        other_worktrees_left_out: history.other_worktrees_left_out,
    }
}

/// The selected lines `added` added, however they matched.
fn added_by_write(added: &LineWrite) -> impl Iterator<Item = &u32> {
    added.exact.iter().chain(&added.ignoring_whitespace).chain(&added.by_fingerprint)
}

/// The conversation whose write added the most of the lines first, then the one that added the
/// most of them exactly, then the latest.
fn rank(found: &LineConversation) -> (usize, usize, Option<i64>) {
    let writes = &found.conversation.writes;
    let best = writes.iter().map(|w| (added_by_write(w).count(), w.exact.len())).max();
    let (added, exact) = best.unwrap_or_default();
    (added, exact, writes.iter().filter_map(|w| w.write.at).max())
}

/// How a selected line matched a line a write added.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Match {
    Exact,
    IgnoringWhitespace,
    /// On the write's fingerprint, which cannot tell the two apart.
    ByFingerprint,
}

/// What one write added of the selection: each selected index with how it matched, the hunks
/// that added them when the change itself was read, and what it was matched on.
struct Added {
    lines: BTreeMap<usize, Match>,
    hunks: Option<Vec<PatchHunk>>,
    /// Those of the hunks that added lines, when only their fingerprint was read.
    ranges: Option<Vec<HunkRange>>,
    matched_on: MatchedOn,
}

/// What the write whose change is `recorded`, or else whose fingerprint is `fingerprint`, added of
/// the `selected` lines, the first of them numbered `first`; none when it has neither.
fn write_added<'a>(
    selected: &[Text<'a>],
    known: &Known<'a>,
    first: u32,
    recorded: Option<&RecordedChange>,
    fingerprint: Option<&Fingerprint>,
) -> Option<Added> {
    let mut lines = BTreeMap::new();
    if let Some(RecordedChange::Patch(hunks)) = recorded {
        let mut adding = Vec::new();
        for hunk in hunks {
            let found = added_by(selected, first, hunk.new_start, &read_lines(hunk));
            if !found.is_empty() {
                adding.push(hunk.clone());
            }
            merge(&mut lines, found);
        }
        return Some(Added { lines, hunks: Some(adding), ranges: None, matched_on: MatchedOn::Change });
    }
    let mut ranges = Vec::new();
    let matched_on = match fingerprint? {
        Fingerprint::Kept(hunks) => {
            for hunk in hunks {
                let left = hunk.lines.iter().enumerate().map(|(at, line)| Left {
                    key: Key::Text(line.hash),
                    added: line.added,
                    text: None,
                    at: (at, at),
                });
                let found = added_by(selected, first, hunk.new_start, &left.collect::<Vec<_>>());
                if !found.is_empty() {
                    ranges.push(kept_range(hunk));
                }
                merge(&mut lines, found);
            }
            MatchedOn::Fingerprint
        }
        Fingerprint::Markers(hunks) => {
            for hunk in hunks {
                let found = added_by(selected, first, hunk.new_start, &marked_lines(hunk, known));
                if !found.is_empty() {
                    ranges.push(marked_range(hunk));
                }
                merge(&mut lines, found);
            }
            MatchedOn::LineMarkers
        }
    };
    Some(Added { lines, hunks: None, ranges: Some(ranges), matched_on })
}

/// A line one hunk of a write matched counts as added exactly if any hunk added it exactly.
fn merge(lines: &mut BTreeMap<usize, Match>, found: Vec<(usize, Match)>) {
    for (index, how) in found {
        let matched = lines.entry(index).or_insert(how);
        if how == Match::Exact {
            *matched = how;
        }
    }
}

/// A line a hunk left in the file, as it is compared, whether the hunk added it, its text when it
/// is known, and how far into the hunk's new side it is: the fewest and the most lines, which
/// differ when lines before it are known only by markers that may be of lines the hunk removed.
struct Left<'a> {
    key: Key,
    added: bool,
    text: Option<&'a str>,
    at: (usize, usize),
}

/// What a line a hunk left is compared on: the hash of its text without whitespace, none when it is
/// blank, or nothing when all that is left of it is a marker no selected line tells, so that it
/// matches no line and ends the run it falls in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Key {
    Text(Option<u64>),
    Unknown,
}

/// The lines `hunk` kept or added, as read from its change.
fn read_lines(hunk: &PatchHunk) -> Vec<Left<'_>> {
    let lines = hunk.lines.iter().filter_map(|line| match line.split_at_checked(1)? {
        ("+", text) => Some((true, text)),
        (" ", text) => Some((false, text)),
        _ => None,
    });
    let left = lines.enumerate().map(|(at, (added, text))| {
        let text = text.strip_suffix('\r').unwrap_or(text);
        Left { key: Key::Text(loose_hash(text)), added, text: Some(text), at: (at, at) }
    });
    left.collect()
}

/// The exact text of each selected line by the hash its marker would keep as a line a hunk kept,
/// added or removed, with or without a carriage return: a marker tells only lines whose text is
/// known.
struct Known<'a>(HashMap<u64, (char, &'a str)>);

impl<'a> Known<'a> {
    fn of(selected: &[Text<'a>]) -> Self {
        let mut known = HashMap::new();
        for line in selected {
            for sign in [' ', '+', '-'] {
                for end in ["", "\r"] {
                    known.insert(marker_hash_of(&format!("{sign}{}{end}", line.exact)), (sign, line.exact));
                }
            }
        }
        Self(known)
    }
}

/// The lines `hunk` left in the file, as the selection tells them from their markers. A line it
/// removed is left out, as is a line whose text is not selected when the lines told already fill
/// its new side. Otherwise such a line may be one it left, unknown, which ends the run it falls in:
/// all the hunk's lines are aligned together, so that a line it kept is not taken for an identical
/// one it added further on. As each unknown line may be one it removed, a line after them is
/// placed anywhere their count allows.
fn marked_lines<'a>(hunk: &MarkedHunk, known: &Known<'a>) -> Vec<Left<'a>> {
    let lines: Vec<Option<(char, &str)>> =
        hunk.lines.iter().filter(|hash| is_line(**hash)).map(|hash| known.0.get(hash).copied()).collect();
    let told = lines.iter().flatten().filter(|(sign, _)| *sign != '-').count();
    let unknown = lines.iter().filter(|line| line.is_none()).count();
    // How many of the unknown lines the hunk left: it removed the others.
    let unknown_left = (hunk.new_lines as usize).saturating_sub(told).min(unknown);
    let (mut told_before, mut unknown_before) = (0usize, 0usize);
    let mut left = Vec::new();
    for line in lines {
        let at = (
            told_before + unknown_before.saturating_sub(unknown - unknown_left),
            told_before + unknown_before.min(unknown_left),
        );
        match line {
            Some(('-', _)) => {}
            Some((sign, text)) => {
                left.push(Left {
                    key: Key::Text(loose_hash(text)),
                    added: sign == '+',
                    text: Some(text),
                    at,
                });
                told_before += 1;
            }
            None => {
                if unknown_left > 0 {
                    left.push(Left { key: Key::Unknown, added: false, text: None, at });
                }
                unknown_before += 1;
            }
        }
    }
    left
}

/// A selected line as it is compared: without its line ending, and loosely without any
/// whitespace, by the hash a fingerprint keeps of it.
struct Text<'a> {
    exact: &'a str,
    loose: String,
    hash: Option<u64>,
}

impl<'a> Text<'a> {
    fn of(line: &'a str) -> Self {
        let exact = line.strip_suffix('\r').unwrap_or(line);
        Self { exact, loose: exact.split_whitespace().collect(), hash: loose_hash(exact) }
    }

    fn is_blank(&self) -> bool {
        self.loose.is_empty()
    }

    /// Whether the line says something of its own, unlike a blank line or punctuation alone.
    fn has_content(&self) -> bool {
        self.loose.chars().any(char::is_alphanumeric)
    }
}

/// The selected lines, by index, that a hunk added and that are not blank, each with how it
/// matched. `first` is the number of the first selected line, and `after` the lines the hunk left
/// from line `new_start` on. Each run of selected lines matching consecutive lines of `after`, when
/// it holds some content, takes its lines: the longest first and, of runs as long, the one nearest
/// where the hunk put its lines, so that a line the hunk kept is not taken for an identical one it
/// added further on. Of runs as near, the one that adds fewest lines comes first: a line that may
/// be a copy the hunk kept is not claimed as one it added.
fn added_by(selected: &[Text<'_>], first: u32, new_start: u32, after: &[Left<'_>]) -> Vec<(usize, Match)> {
    let mut runs = runs_with_content(selected, &after.iter().map(|line| line.key).collect::<Vec<_>>());
    // No unknown line falls inside a run, so its first line places all of it.
    let distance = |i: usize, j: usize| {
        let line = u64::from(first) + i as u64;
        let (fewest, most) = after[j].at;
        let (from, to) = (u64::from(new_start) + fewest as u64, u64::from(new_start) + most as u64);
        from.saturating_sub(line).max(line.saturating_sub(to))
    };
    let adds = |j: usize, length: usize| after[j..j + length].iter().filter(|line| line.added).count();
    runs.sort_by_key(|&(i, j, length)| (Reverse(length), distance(i, j), adds(j, length), i));
    let mut taken = vec![false; selected.len()];
    let mut added = Vec::new();
    for (i, j, length) in runs {
        for k in 0..length {
            if std::mem::replace(&mut taken[i + k], true) {
                continue;
            }
            let (line, selected) = (&after[j + k], &selected[i + k]);
            if line.added && !selected.is_blank() {
                let how = match line.text {
                    Some(text) if text == selected.exact => Match::Exact,
                    Some(_) => Match::IgnoringWhitespace,
                    None => Match::ByFingerprint,
                };
                added.push((i + k, how));
            }
        }
    }
    added
}

/// Each maximal run of `selected` lines matching consecutive lines of `after`, given by their
/// keys, that holds a line with content, as (first selected index, first index in `after`, length).
/// Only matches of selected lines with content start a run, so blank and punctuation lines are
/// compared only next to one, and each pair of lines is compared at most once: the work follows
/// the matches, not the product of the two lengths.
fn runs_with_content(selected: &[Text<'_>], after: &[Key]) -> Vec<(usize, usize, usize)> {
    let same = |i: usize, j: usize| after[j] == Key::Text(selected[i].hash);
    let mut at: HashMap<u64, Vec<usize>> = HashMap::new();
    for (j, key) in after.iter().enumerate() {
        if let Key::Text(Some(hash)) = key {
            at.entry(*hash).or_default().push(j);
        }
    }
    // Per diagonal `j + selected.len() - i`, the selected index its last run ended at.
    let mut reached = vec![0usize; selected.len() + after.len()];
    let mut runs = Vec::new();
    for (i, line) in selected.iter().enumerate().filter(|(_, line)| line.has_content()) {
        for &j in line.hash.and_then(|hash| at.get(&hash)).into_iter().flatten() {
            let diagonal = j + selected.len() - i;
            if i < reached[diagonal] {
                continue;
            }
            let back = (1..=i.min(j)).take_while(|&k| same(i - k, j - k)).count();
            let (start, from) = (i - back, j - back);
            let length =
                (start..selected.len()).zip(from..after.len()).take_while(|&(i, j)| same(i, j)).count();
            reached[diagonal] = start + length;
            runs.push((start, from, length));
        }
    }
    runs
}

#[cfg(test)]
mod tests;
