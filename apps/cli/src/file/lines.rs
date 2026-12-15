//! `catch file <path> --lines`: the writes whose recorded changes added selected lines of the file
//! as it is now.

use std::fmt;

use anyhow::Context;
use catch_domain::{LineHistory, LineSelection, LineWrite, MatchedOn};
use catch_source::SourceAdapter;
use catch_store::Reader;

use super::{Asked, change, json, notices, print_heading, print_write};
use crate::Outcome;
use crate::complete_reads::CompleteReads;

/// The lines asked for, counted from one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Lines {
    first: u32,
    last: u32,
}

impl fmt::Display for Lines {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.first == self.last {
            write!(f, "{}", self.first)
        } else {
            write!(f, "{}-{}", self.first, self.last)
        }
    }
}

/// `80-95` or `80`.
pub(crate) fn parse_lines(text: &str) -> Result<Lines, String> {
    let (first, last) = text.split_once('-').unwrap_or((text, text));
    let number = |n: &str| n.trim().parse::<u32>().ok().filter(|n| *n > 0);
    match (number(first), number(last)) {
        (Some(first), Some(last)) if first <= last => Ok(Lines { first, last }),
        _ => Err("expected a line number or a range of them such as 80-95, counting from 1".to_owned()),
    }
}

pub(super) fn run(
    reader: &Reader,
    adapters: &[SourceAdapter],
    path: &str,
    lines: Lines,
    asked: &Asked,
    reads: &CompleteReads,
) -> anyhow::Result<Outcome> {
    let selection = select(path, lines)?;
    anyhow::ensure!(
        !selection.counted().is_empty(),
        "{} of {path} {} blank: choose lines with something to match",
        named(lines),
        if lines.first == lines.last { "is" } else { "are" }
    );
    let found =
        catch_engine::file_history::masked_line_history(reader, adapters, path, &selection, asked.diff)?;
    let history = &found.lines;
    let excluded = reader.excluded_dirs()?.len();
    if asked.json {
        let selected = json::Selected { path, first: lines.first, last: lines.last };
        crate::json::print(&json::Matched::of(history, selected, excluded, found.masked, reads.json()))?;
    } else {
        print_lines(history, lines.last - lines.first + 1);
    }
    let (here, elsewhere) = (history.left_out, history.other_worktrees_left_out);
    let left_out = notices(here, elsewhere, excluded, found.masked);
    for notice in line_notices(history).into_iter().chain(left_out) {
        eprintln!("catch: {notice}");
    }
    eprintln!("catch: {}", reads.notice());
    Ok(Outcome::of_list(history.conversations.is_empty()))
}

fn named(lines: Lines) -> String {
    if lines.first == lines.last { format!("line {lines}") } else { format!("lines {lines}") }
}

/// The lines asked for, as the file has them now.
fn select(path: &str, lines: Lines) -> anyhow::Result<LineSelection> {
    let bytes = std::fs::read(path)
        .with_context(|| format!("cannot read {path}: --lines matches the lines it has now"))?;
    let text =
        String::from_utf8(bytes).ok().with_context(|| format!("{path} is not text, so it has no lines"))?;
    let all: Vec<&str> = text.lines().collect();
    let count = all.len();
    anyhow::ensure!(count > 0, "{path} is empty");
    anyhow::ensure!(lines.last as usize <= count, "{path} has {count} lines: choose lines from 1 to {count}");
    let chosen = &all[lines.first as usize - 1..lines.last as usize];
    Ok(LineSelection { first: lines.first, lines: chosen.iter().map(|line| (*line).to_owned()).collect() })
}

fn print_lines(history: &LineHistory, selected: u32) {
    for found in &history.conversations {
        let conversation = &found.conversation;
        print_heading(conversation, conversation.writes.iter().rev().find_map(|added| added.write.at));
        if let Some(worktree) = &found.worktree {
            println!("  in another worktree: {worktree}");
        }
        for added in &conversation.writes {
            print_write(
                &added.write,
                &format!("{}: {}", change(&added.write), what_it_added(added, history.counted, selected)),
            );
        }
    }
    if !history.unmatched.is_empty() {
        println!(
            "no change Catch read added {}; Catch does not see changes made by shell commands, scripts or by hand",
            numbers(&history.unmatched)
        );
    }
}

/// How many of the `counted` lines that are not blank, of the `selected`, a write added, and how
/// closely.
fn what_it_added(added: &LineWrite, counted: u32, selected: u32) -> String {
    let (exact, loose) = (added.exact.len(), added.ignoring_whitespace.len());
    // Blank lines are not matched, so a count that leaves them out says so.
    let which = if counted < selected { "non-blank selected" } else { "selected" };
    // A write is matched either on its change or, when that could not be read, on its fingerprint.
    let fingerprinted = &added.by_fingerprint;
    if !fingerprinted.is_empty() {
        return match (fingerprinted.len() == counted as usize, counted) {
            (true, 1) => format!("added the {which} line, by its fingerprint"),
            (true, n) => format!("added all {n} {which} lines, by its fingerprint"),
            (false, n) => {
                format!(
                    "added {} of {n} {which} lines by its fingerprint: {}",
                    fingerprinted.len(),
                    spans(fingerprinted)
                )
            }
        };
    }
    let markers = added.matched_on == MatchedOn::LineMarkers;
    let (by, after) = if markers { (" by its line markers", ", by its line markers") } else { ("", "") };
    match (exact + loose == counted as usize, loose, counted) {
        (true, 0, 1) => format!("added the {which} line{after}"),
        (true, 0, n) => format!("added all {n} {which} lines{after}"),
        (true, _, 1) => format!("added the {which} line, with other whitespace{after}"),
        (true, loose, n) => {
            format!("added all {n} {which} lines, {loose} of them with other whitespace{after}")
        }
        (false, _, n) => {
            let mut lines: Vec<u32> = added.exact.iter().chain(&added.ignoring_whitespace).copied().collect();
            lines.sort_unstable();
            format!("added {} of {n} {which} lines{by}: {}", exact + loose, spans(&lines))
        }
    }
}

/// `line 81` or `lines 81, 84-86` from sorted line numbers.
fn numbers(lines: &[u32]) -> String {
    let noun = if lines.len() == 1 { "line" } else { "lines" };
    format!("{noun} {}", spans(lines))
}

/// `81, 84-86` from sorted line numbers.
fn spans(lines: &[u32]) -> String {
    let mut runs: Vec<(u32, u32)> = Vec::new();
    for &line in lines {
        match runs.last_mut() {
            Some((_, last)) if *last + 1 == line => *last = line,
            _ => runs.push((line, line)),
        }
    }
    let spans: Vec<String> = runs
        .iter()
        .map(|&(first, last)| if first == last { first.to_string() } else { format!("{first}-{last}") })
        .collect();
    spans.join(", ")
}

/// What the lines' history leaves out or could not tell (ADR-0015 §5).
fn line_notices(history: &LineHistory) -> Vec<String> {
    let mut notices = Vec::new();
    match history.more {
        0 => {}
        1 => notices.push(
            "1 more conversation added some of these lines; choose fewer or more distinctive lines to tell them apart"
                .to_owned(),
        ),
        n => notices.push(format!(
            "{n} more conversations added some of these lines; choose fewer or more distinctive lines to tell them apart"
        )),
    }
    let matched_on = |on: MatchedOn| {
        let writes = history.conversations.iter().flat_map(|found| &found.conversation.writes);
        writes.filter(|added| added.matched_on == on).count()
    };
    match matched_on(MatchedOn::Fingerprint) {
        0 => {}
        1 => notices.push(
            "1 write was matched on the fingerprint Catch keeps of its change, which could not be read from its session file; a fingerprint cannot tell a line added exactly from one with other whitespace"
                .to_owned(),
        ),
        n => notices.push(format!(
            "{n} writes were matched on the fingerprints Catch keeps of their changes, which could not be read from their session files; a fingerprint cannot tell a line added exactly from one with other whitespace"
        )),
    }
    match matched_on(MatchedOn::LineMarkers) {
        0 => {}
        1 => notices.push(
            "1 write was matched on the markers Catch keeps of its change's lines, as the change could not be read from its session file and has no fingerprint; markers find only lines that still have the exact text the write left"
                .to_owned(),
        ),
        n => notices.push(format!(
            "{n} writes were matched on the markers Catch keeps of their changes' lines, as the changes could not be read from their session files and have no fingerprint; markers find only lines that still have the exact text the writes left"
        )),
    }
    match history.unread {
        0 => {}
        1 => notices.push(
            "the change of 1 write to this file could not be read and may have added some of these lines; catch file --diff shows why"
                .to_owned(),
        ),
        n => notices.push(format!(
            "the changes of {n} writes to this file could not be read and may have added some of these lines; catch file --diff shows why"
        )),
    }
    notices
}

#[cfg(test)]
mod tests {
    use catch_domain::{AgentId, FileChange, FileConversation, FileWrite, LineConversation, WriteRecord};

    use super::*;

    #[test]
    fn lines_are_a_number_or_a_range_counted_from_one() {
        assert_eq!(parse_lines("80-95"), Ok(Lines { first: 80, last: 95 }));
        assert_eq!(parse_lines("7").map(|lines| lines.to_string()), Ok("7".to_owned()));
        for wrong in ["0", "95-80", "0-3", "-3", "3-", "a", "1-2-3", ""] {
            assert!(parse_lines(wrong).is_err(), "{wrong}");
        }
    }

    fn added(exact: &[u32], loose: &[u32]) -> LineWrite {
        let write = FileWrite {
            at: None,
            change: FileChange::Modified,
            record: WriteRecord { source: String::new(), seq: 0, path: String::new() },
            recorded: None,
            ranges: None,
            prompt: None,
            earlier_path: None,
        };
        LineWrite {
            write,
            exact: exact.to_vec(),
            ignoring_whitespace: loose.to_vec(),
            by_fingerprint: Vec::new(),
            matched_on: MatchedOn::Change,
        }
    }

    #[test]
    fn a_write_says_how_many_selected_lines_it_added_and_how_closely() {
        assert_eq!(what_it_added(&added(&[3], &[]), 1, 1), "added the selected line");
        assert_eq!(what_it_added(&added(&[], &[3]), 1, 1), "added the selected line, with other whitespace");
        assert_eq!(what_it_added(&added(&[3, 4], &[]), 2, 2), "added all 2 selected lines");
        assert_eq!(
            what_it_added(&added(&[3], &[4, 5]), 3, 3),
            "added all 3 selected lines, 2 of them with other whitespace"
        );
        assert_eq!(what_it_added(&added(&[9, 4], &[5]), 5, 5), "added 3 of 5 selected lines: 4-5, 9");
        // Blank lines are not matched, and the count says it leaves them out.
        assert_eq!(what_it_added(&added(&[9, 10], &[]), 4, 6), "added 2 of 4 non-blank selected lines: 9-10");
        assert_eq!(what_it_added(&added(&[9], &[]), 1, 2), "added the non-blank selected line");
        // A fingerprint cannot tell how closely.
        let fingerprinted = |lines: &[u32]| LineWrite { by_fingerprint: lines.to_vec(), ..added(&[], &[]) };
        assert_eq!(
            what_it_added(&fingerprinted(&[3, 4]), 2, 2),
            "added all 2 selected lines, by its fingerprint"
        );
        assert_eq!(
            what_it_added(&fingerprinted(&[9, 10]), 4, 6),
            "added 2 of 4 non-blank selected lines by its fingerprint: 9-10"
        );
        // Line markers tell how closely, and the write says it was found by them.
        let marked = |exact: &[u32], loose: &[u32]| LineWrite {
            matched_on: MatchedOn::LineMarkers,
            ..added(exact, loose)
        };
        assert_eq!(
            what_it_added(&marked(&[3, 4], &[]), 2, 2),
            "added all 2 selected lines, by its line markers"
        );
        assert_eq!(
            what_it_added(&marked(&[9], &[10]), 4, 6),
            "added 2 of 4 non-blank selected lines by its line markers: 9-10"
        );
    }

    #[test]
    fn line_numbers_read_as_spans() {
        assert_eq!(numbers(&[81]), "line 81");
        assert_eq!(numbers(&[81, 84, 85, 86, 90, 91]), "lines 81, 84-86, 90-91");
    }

    #[test]
    fn what_was_left_out_or_unread_is_told_apart() {
        let history = |more, unread| LineHistory {
            conversations: Vec::new(),
            more,
            counted: 1,
            unmatched: Vec::new(),
            unread,
            left_out: 0,
            other_worktrees_left_out: 0,
        };
        assert!(line_notices(&history(0, 0)).is_empty());
        assert_eq!(
            line_notices(&history(1, 1)),
            [
                "1 more conversation added some of these lines; choose fewer or more distinctive lines to tell them apart",
                "the change of 1 write to this file could not be read and may have added some of these lines; catch file --diff shows why",
            ]
        );
        assert_eq!(
            line_notices(&history(3, 2)),
            [
                "3 more conversations added some of these lines; choose fewer or more distinctive lines to tell them apart",
                "the changes of 2 writes to this file could not be read and may have added some of these lines; catch file --diff shows why",
            ]
        );
        // What a write whose change could not be read was matched on, and what that cannot tell.
        let matched = |on: MatchedOn| LineHistory {
            conversations: vec![LineConversation {
                worktree: None,
                conversation: FileConversation {
                    agent: AgentId("claude-code".into()),
                    session_id: "s".into(),
                    project_id: String::new(),
                    title: None,
                    writes: vec![LineWrite { matched_on: on, ..added(&[1], &[]) }],
                },
            }],
            ..history(0, 0)
        };
        assert!(line_notices(&matched(MatchedOn::Change)).is_empty());
        assert_eq!(
            line_notices(&matched(MatchedOn::LineMarkers)),
            [
                "1 write was matched on the markers Catch keeps of its change's lines, as the change could not be read from its session file and has no fingerprint; markers find only lines that still have the exact text the write left"
            ]
        );
    }
}
