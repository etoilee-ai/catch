//! `catch file --json`, with `--diff` and `--lines`: the history the text lists, with the counts its
//! notices give of what it leaves out (ADR-0015 §5).

use catch_domain::{
    FileChange, FileConversation, FileHistory, FileWrite, HunkRange, LineHistory, MatchedOn, RecordedChange,
};
use serde::Serialize;

use crate::complete_reads::CompleteRead;
use crate::json::{Project, time};

#[derive(Serialize)]
pub(super) struct History<'a> {
    path: &'a str,
    conversations: Vec<Conversation<'a, Write<'a>>>,
    /// Conversations that wrote the file and are archived or in a project the user hid.
    left_out: u32,
    other_worktrees: Vec<Worktree<'a>>,
    other_worktrees_left_out: u32,
    /// Directories the user excluded: Catch keeps nothing from them, so it cannot count them.
    excluded_directories: usize,
    /// Secrets masked in the words and changes shown.
    masked: u32,
    /// When a sync last read every file of each agent: how far an empty result can be trusted.
    sources: Vec<CompleteRead<'a>>,
}

/// The same file in another working tree of its repository.
#[derive(Serialize)]
struct Worktree<'a> {
    path: &'a str,
    conversations: Vec<Conversation<'a, Write<'a>>>,
}

#[derive(Serialize)]
struct Conversation<'a, W> {
    agent: &'a str,
    session_id: &'a str,
    #[serde(flatten)]
    project: Project<'a>,
    title: Option<&'a str>,
    writes: Vec<W>,
}

#[derive(Serialize)]
struct Write<'a> {
    at: Option<String>,
    /// `created`, `modified`, `moved_from` or `moved_to`.
    change: &'static str,
    /// Where a move brought the file from or took it to; none for other changes.
    moved_path: Option<&'a str>,
    /// Where the file was when this was written, before moves brought it to the path listed.
    earlier_path: Option<&'a str>,
    /// What the user last said before the write, on the first write after those words only.
    prompt: Option<&'a str>,
    /// With `--diff`, the change or why it is not shown; none otherwise.
    diff: Option<Diff<'a>>,
}

/// Every key is present whatever the status, as everywhere in `--json`.
#[derive(Serialize)]
struct Diff<'a> {
    /// `shown`; `source_missing` when the session file is not where the last sync found it;
    /// `source_unreadable`; `source_changed` when it no longer holds the write where the last sync
    /// found it; `not_recorded` when the agent recorded the write but not its change.
    status: &'static str,
    /// The change, when shown.
    hunks: Option<Vec<Hunk<'a>>>,
    /// Why the session file could not be read, when it could not.
    reason: Option<&'a str>,
    /// When the change is not shown, where its hunks were and how many lines they added and
    /// removed, as Catch keeps them; none when it keeps none.
    ranges: Option<Vec<Range>>,
}

/// Where a hunk was, as in a unified diff's header, and how many lines it added and removed.
#[derive(Serialize)]
struct Range {
    old_start: u32,
    old_lines: u32,
    new_start: u32,
    new_lines: u32,
    added: u32,
    removed: u32,
}

/// A unified diff hunk, each line after its `' '`, `'-'` or `'+'`.
#[derive(Serialize)]
struct Hunk<'a> {
    old_start: u32,
    old_lines: u32,
    new_start: u32,
    new_lines: u32,
    lines: &'a [String],
}

impl<'a> History<'a> {
    pub(super) fn of(
        history: &'a FileHistory,
        excluded_directories: usize,
        masked: u32,
        sources: Vec<CompleteRead<'a>>,
    ) -> Self {
        let file = &history.file;
        // As in the text, a worktree whose conversations are all left out is only counted.
        let other_worktrees = history
            .other_worktrees
            .iter()
            .filter(|other| !other.conversations.is_empty())
            .map(|other| Worktree { path: &other.path, conversations: listed(&other.conversations) });
        Self {
            path: &file.path,
            conversations: listed(&file.conversations),
            left_out: file.left_out,
            other_worktrees: other_worktrees.collect(),
            other_worktrees_left_out: history.other_worktrees_left_out,
            excluded_directories,
            masked,
            sources,
        }
    }
}

fn listed(conversations: &[FileConversation]) -> Vec<Conversation<'_, Write<'_>>> {
    conversations
        .iter()
        .map(|found| conversation(found, found.writes.iter().map(Write::of).collect()))
        .collect()
}

fn conversation<'a, W, Of>(found: &'a FileConversation<Of>, writes: Vec<W>) -> Conversation<'a, W> {
    Conversation {
        agent: found.agent.as_str(),
        session_id: &found.session_id,
        project: Project::of(&found.project_id),
        title: found.title.as_deref(),
        writes,
    }
}

impl<'a> Write<'a> {
    fn of(write: &'a FileWrite) -> Self {
        let (change, moved_path) = match &write.change {
            FileChange::Created => ("created", None),
            FileChange::Modified => ("modified", None),
            FileChange::MovedFrom(from) => ("moved_from", Some(from.as_str())),
            FileChange::MovedTo(to) => ("moved_to", Some(to.as_str())),
        };
        Self {
            at: time(write.at),
            change,
            moved_path,
            earlier_path: write.earlier_path.as_deref(),
            prompt: write.prompt.as_deref(),
            diff: write.recorded.as_ref().map(|recorded| Diff::of(recorded, write.ranges.as_deref())),
        }
    }
}

impl<'a> Diff<'a> {
    fn of(recorded: &'a RecordedChange, ranges: Option<&[HunkRange]>) -> Self {
        let ranges = ranges.map(|ranges| {
            let range = |range: &HunkRange| Range {
                old_start: range.old_start,
                old_lines: range.old_lines,
                new_start: range.new_start,
                new_lines: range.new_lines,
                added: range.added,
                removed: range.removed,
            };
            ranges.iter().map(range).collect()
        });
        let status = |status| Self { status, hunks: None, reason: None, ranges: None };
        match recorded {
            RecordedChange::Patch(hunks) => Self {
                hunks: Some(
                    hunks
                        .iter()
                        .map(|hunk| Hunk {
                            old_start: hunk.old_start,
                            old_lines: hunk.old_lines,
                            new_start: hunk.new_start,
                            new_lines: hunk.new_lines,
                            lines: &hunk.lines,
                        })
                        .collect(),
                ),
                ..status("shown")
            },
            RecordedChange::SourceMissing => Self { ranges, ..status("source_missing") },
            RecordedChange::SourceUnreadable(reason) => {
                Self { reason: Some(reason.as_str()), ranges, ..status("source_unreadable") }
            }
            RecordedChange::SourceChanged => Self { ranges, ..status("source_changed") },
            RecordedChange::NotRecorded => Self { ranges, ..status("not_recorded") },
        }
    }
}

/// The lines `--lines` was asked about.
#[derive(Clone, Copy)]
pub(super) struct Selected<'a> {
    pub(super) path: &'a str,
    pub(super) first: u32,
    pub(super) last: u32,
}

/// `catch file --lines`.
#[derive(Serialize)]
pub(super) struct Matched<'a> {
    path: &'a str,
    first: u32,
    last: u32,
    /// The selected lines that are not blank: a blank line has nothing to match.
    counted: u32,
    conversations: Vec<LineConversation<'a>>,
    /// How many more conversations added some of the lines than are listed.
    more: u32,
    /// The lines counted that no change read added, by number.
    unmatched: &'a [u32],
    /// Writes to the file whose change could not be read: they may have added some of the lines.
    unread: u32,
    left_out: u32,
    other_worktrees_left_out: u32,
    excluded_directories: usize,
    masked: u32,
    sources: Vec<CompleteRead<'a>>,
}

#[derive(Serialize)]
struct LineConversation<'a> {
    /// The path it wrote in another worktree; none for the selected file itself.
    worktree: Option<&'a str>,
    #[serde(flatten)]
    conversation: Conversation<'a, Added<'a>>,
}

/// A write that added selected lines, with its hunks that did under `diff` when asked for, or why
/// its change could not be read when only what the archive keeps of it tells.
#[derive(Serialize)]
struct Added<'a> {
    #[serde(flatten)]
    write: Write<'a>,
    /// The selected lines it added as they are now, by number.
    exact: &'a [u32],
    /// The selected lines it added that differ from them now only in whitespace.
    ignoring_whitespace: &'a [u32],
    /// The selected lines its fingerprint says it added, when its change could not be read: a
    /// fingerprint cannot tell how closely.
    by_fingerprint: &'a [u32],
    /// `change` read from its session file, its `fingerprint`, or the `line_markers` Catch keeps
    /// of its change's lines when it keeps no fingerprint.
    matched_on: &'static str,
}

impl<'a> Matched<'a> {
    pub(super) fn of(
        history: &'a LineHistory,
        selected: Selected<'a>,
        excluded_directories: usize,
        masked: u32,
        sources: Vec<CompleteRead<'a>>,
    ) -> Self {
        let conversations = history.conversations.iter().map(|found| {
            let writes = found.conversation.writes.iter().map(|added| Added {
                write: Write::of(&added.write),
                exact: &added.exact,
                ignoring_whitespace: &added.ignoring_whitespace,
                by_fingerprint: &added.by_fingerprint,
                matched_on: match added.matched_on {
                    MatchedOn::Change => "change",
                    MatchedOn::Fingerprint => "fingerprint",
                    MatchedOn::LineMarkers => "line_markers",
                },
            });
            LineConversation {
                worktree: found.worktree.as_deref(),
                conversation: conversation(&found.conversation, writes.collect()),
            }
        });
        Self {
            path: selected.path,
            first: selected.first,
            last: selected.last,
            counted: history.counted,
            conversations: conversations.collect(),
            more: history.more,
            unmatched: &history.unmatched,
            unread: history.unread,
            left_out: history.left_out,
            other_worktrees_left_out: history.other_worktrees_left_out,
            excluded_directories,
            masked,
            sources,
        }
    }
}
