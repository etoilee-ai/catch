//! The conversations whose agents' write tools reported writing one file.

use crate::{AgentId, Millis};

/// A file's writes, and its counterparts' in the other working trees of its repository: a
/// worktree is usually another branch, so its writes are listed apart rather than mixed in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileHistory {
    pub file: FileWrites,
    /// The same relative path in each other working tree that has writes, the one with the latest
    /// write first.
    pub other_worktrees: Vec<FileWrites>,
    /// The conversations out of sight in `other_worktrees`, each counted once however many of them
    /// it wrote in.
    pub other_worktrees_left_out: u32,
}

/// Every conversation the app shows that wrote one path, and how many more the app keeps out of
/// sight because they are archived or their project is hidden.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileWrites {
    /// As it was asked for, or as an agent wrote it in another working tree.
    pub path: String,
    /// The conversation with the latest write first.
    pub conversations: Vec<FileConversation>,
    pub left_out: u32,
}

/// One conversation and each write its agent's write tools reported to the file, sub-agents'
/// included, at its path or at one it had before.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileConversation<W = FileWrite> {
    pub agent: AgentId,
    pub session_id: String,
    /// `""` for an unclassified conversation, as in `SessionSummary`.
    pub project_id: String,
    /// The title the source recorded, or else the user's first prompt, verbatim.
    pub title: Option<String>,
    /// In the order they were written; writes whose records carry no time come last.
    pub writes: Vec<W>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileWrite {
    pub at: Option<Millis>,
    pub change: FileChange,
    pub record: WriteRecord,
    /// The change as the session file holds it, read only when asked for; none otherwise.
    pub recorded: Option<RecordedChange>,
    /// When the change was asked for and could not be read, where its hunks were and how many lines
    /// they added and removed, as the archive keeps them; none otherwise or when it keeps none.
    pub ranges: Option<Vec<crate::HunkRange>>,
    /// What the user last said in the conversation's main thread at or before the write,
    /// verbatim, given on the first write after those words only; the writes that follow share
    /// it. None for a write without a time.
    pub prompt: Option<String>,
    /// Where the file was when this was written, before moves brought it to the path listed:
    /// what was written to it there is its history too.
    pub earlier_path: Option<String>,
}

/// What a write tool did to the file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileChange {
    Created,
    Modified,
    /// It moved the file here from this path.
    MovedFrom(String),
    /// It moved the file away to this path.
    MovedTo(String),
}

/// Where a write is recorded: the record at `seq` in the agent's session file `source`, as the
/// archive knows them, with the path the write reported as the agent spelled it.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct WriteRecord {
    pub source: String,
    pub seq: i64,
    pub path: String,
}

/// What the agent's session file still holds of the change a write made: the archive keeps no file
/// contents (ADR-0001 §4), so the change is read from the session file while the agent keeps it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RecordedChange {
    /// The change as unified diff hunks; none for an empty file created.
    Patch(Vec<PatchHunk>),
    /// The session file is not where the last sync found it: the agent deleted it, or moved it
    /// since, as Codex does when a conversation is archived.
    SourceMissing,
    /// The session file could not be read, for this reason.
    SourceUnreadable(crate::SystemText),
    /// The session file no longer holds the write where the last sync found it.
    SourceChanged,
    /// The record reports the write but holds no change for it.
    NotRecorded,
}

/// One hunk of a unified diff, with the lines as unified diffs write them: `' '` before a line
/// kept, `'-'` before one removed, `'+'` before one added.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PatchHunk {
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub lines: Vec<String>,
}

/// Lines the user selected in a file, with their text as the file has it now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LineSelection {
    /// The number of the first line, counted from one.
    pub first: u32,
    pub lines: Vec<String>,
}

impl LineSelection {
    /// The number of the selected line at `index` in `lines`.
    pub fn number(&self, index: usize) -> u32 {
        self.first.saturating_add(u32::try_from(index).unwrap_or(u32::MAX))
    }

    /// The numbers of the selected lines that are not blank: a blank line carries nothing to match.
    pub fn counted(&self) -> Vec<u32> {
        let lines = self.lines.iter().enumerate();
        lines.filter(|(_, line)| !line.trim().is_empty()).map(|(index, _)| self.number(index)).collect()
    }
}

/// The writes whose recorded changes added lines identical to selected ones. A match
/// is evidence that a write added such a line, not proof that the line comes from it: the same
/// text may have been put there again since by a shell command, a script or by hand.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LineHistory {
    /// The conversations whose writes added the most of the selected lines first, here and in the
    /// other working trees of the file's repository.
    pub conversations: Vec<LineConversation>,
    /// How many more conversations added some of the lines than are listed.
    pub more: u32,
    /// The selected lines that are not blank: a blank line carries nothing to match.
    pub counted: u32,
    /// The lines among those counted that no change read or fingerprint added, by number.
    pub unmatched: Vec<u32>,
    /// The writes to the file, here and in its other working trees, whose change could not be
    /// read and of which the archive keeps no fingerprint or line markers: they may have added
    /// some of the lines too.
    pub unread: u32,
    /// As in `FileHistory`, the conversations kept out of sight here and elsewhere.
    pub left_out: u32,
    pub other_worktrees_left_out: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LineConversation {
    /// The path in another working tree it wrote, none for the selected file itself.
    pub worktree: Option<String>,
    /// With only the writes that added selected lines.
    pub conversation: FileConversation<LineWrite>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LineWrite {
    /// With `recorded` holding the hunks that added selected lines, when they were asked for.
    pub write: FileWrite,
    /// The selected lines it added as they are now, by number.
    pub exact: Vec<u32>,
    /// The selected lines it added that differ from them now only in whitespace.
    pub ignoring_whitespace: Vec<u32>,
    /// The selected lines its fingerprint says it added, when its change could not be read: a
    /// fingerprint cannot tell a line added exactly from one that differs only in whitespace
    /// (ADR-0016 §5).
    pub by_fingerprint: Vec<u32>,
    pub matched_on: MatchedOn,
}

/// What a write's lines were matched on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MatchedOn {
    /// Its change, read from its session file.
    Change,
    /// The fingerprint the archive keeps of its change, which gives only `by_fingerprint` lines.
    Fingerprint,
    /// The marker the archive keeps of each line of its change, when it keeps no fingerprint of
    /// it: a write archived before fingerprints or to a file that usually holds secrets. Only a
    /// line whose exact text is selected can be found in it, so lines it kept or added that have
    /// changed since break the runs they were part of (ADR-0016 §5).
    LineMarkers,
}

/// How many writes one session file recorded in one month, which can show their change only while
/// the file is there: the archive keeps no file contents (ADR-0001 §4).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourceWrites {
    pub agent: AgentId,
    /// The session file as the archive last read it.
    pub source: String,
    /// The month of the writes as `2026-11`, in UTC; none for writes whose records carry no time.
    pub month: Option<String>,
    pub writes: u32,
}

/// Each session file's writes, and how many writes the app keeps out of sight were not counted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WriteSources {
    pub sources: Vec<SourceWrites>,
    /// Those of archived conversations and hidden projects.
    pub left_out: u32,
}

/// How many of one agent's writes in one month are in session files that are gone or cannot be
/// opened now, so that their changes cannot be shown. A file that opens may still have changed
/// since the archive read it, which only reading a write's record tells (`RecordedChange`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MonthWrites {
    pub agent: AgentId,
    /// As in `SourceWrites`.
    pub month: Option<String>,
    pub writes: u32,
    /// Not where the archive last read them: deleted, or moved since the last sync.
    pub gone: u32,
    pub unopened: u32,
}
