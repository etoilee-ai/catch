//! A file's history for the CLI, which the user may pipe to an agent: the recorded words in it are
//! masked as copied context is (ADR-0015 §5, ADR-0004 §4). And how much of all files' history can
//! still show its changes.

use catch_domain::{FileHistory, LineHistory, LineSelection, MonthWrites, PatchHunk, RecordedChange};
use catch_source::SourceAdapter;
use catch_store::Reader;

use crate::EngineError;

/// A file's history with secrets masked in every recorded word, and how many were masked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MaskedFileHistory {
    pub history: FileHistory,
    pub masked: u32,
}

/// The conversations whose write tools reported writing `path` here and in its repository's
/// other working trees (`Reader::file_history`), with each text masked whole, before anything
/// shortens it.
pub fn masked_file_history(reader: &Reader, path: &str) -> Result<MaskedFileHistory, EngineError> {
    let mut history = reader.file_history(path)?;
    let mut masked = 0u32;
    let files = std::iter::once(&mut history.file).chain(&mut history.other_worktrees);
    for conversation in files.flat_map(|file| &mut file.conversations) {
        masked = masked.saturating_add(mask_text(&mut conversation.title));
        for write in &mut conversation.writes {
            masked = masked.saturating_add(mask_text(&mut write.prompt));
        }
    }
    Ok(MaskedFileHistory { history, masked })
}

/// Reads the change each write in `found` made from its agent's session file
/// (`catch_query::file_changes::read_changes`), with secrets masked in it and counted with the rest,
/// and where the archive keeps them, the ranges and counts of the changes that could not be read
/// (`catch_query::file_fingerprints::read_ranges`): they hold no text to mask.
pub fn read_masked_changes(
    reader: &Reader,
    adapters: &[SourceAdapter],
    found: &mut MaskedFileHistory,
) -> Result<(), EngineError> {
    catch_query::file_changes::read_changes(adapters, &mut found.history);
    catch_query::file_fingerprints::read_ranges(reader, adapters, &mut found.history)?;
    let history = &mut found.history;
    let files = std::iter::once(&mut history.file).chain(&mut history.other_worktrees);
    for write in files.flat_map(|file| &mut file.conversations).flat_map(|c| &mut c.writes) {
        found.masked = found.masked.saturating_add(mask_change(&mut write.recorded));
    }
    Ok(())
}

/// The writes that added selected lines, with secrets masked in what is shown, and how many were.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MaskedLineHistory {
    pub lines: LineHistory,
    pub masked: u32,
}

/// The writes whose changes, read from their agents' session files or else from the fingerprints
/// the archive keeps of them, added lines of `selection` in the file at `path`
/// (`catch_query::file_lines::added_lines`), with the hunks that added them when `with_hunks`.
/// Only what is shown is masked, so the count covers it alone.
pub fn masked_line_history(
    reader: &Reader,
    adapters: &[SourceAdapter],
    path: &str,
    selection: &LineSelection,
    with_hunks: bool,
) -> Result<MaskedLineHistory, EngineError> {
    let mut history = reader.file_history(path)?;
    catch_query::file_changes::read_changes(adapters, &mut history);
    let fingerprints = catch_query::file_fingerprints::read_fingerprints(reader, adapters, &history)?;
    let mut lines = catch_query::file_lines::added_lines(&history, &fingerprints, selection, with_hunks);
    let masked = mask_lines(&mut lines);
    Ok(MaskedLineHistory { lines, masked })
}

/// Masks the title, words and hunks of each write `lines` shows, and counts what it masked.
fn mask_lines(lines: &mut LineHistory) -> u32 {
    let mut masked = 0u32;
    for found in &mut lines.conversations {
        masked = masked.saturating_add(mask_text(&mut found.conversation.title));
        for added in &mut found.conversation.writes {
            masked = masked.saturating_add(mask_text(&mut added.write.prompt));
            masked = masked.saturating_add(mask_change(&mut added.write.recorded));
        }
    }
    masked
}

/// Each agent's writes by month, and how many writes the app keeps out of sight were not counted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WritesByMonth {
    pub months: Vec<MonthWrites>,
    pub left_out: u32,
}

/// How many of the writes the archive holds are in session files that are gone or cannot be opened
/// now, so that `catch file` can no longer show their changes, by agent and month
/// (`catch_query::file_changes::writes_by_month`). Paths and words stay out of it: there is
/// nothing to mask.
pub fn writes_by_month(reader: &Reader, adapters: &[SourceAdapter]) -> Result<WritesByMonth, EngineError> {
    let sources = reader.write_sources()?;
    let months = catch_query::file_changes::writes_by_month(adapters, &sources);
    Ok(WritesByMonth { months, left_out: sources.left_out })
}

fn mask_text(text: &mut Option<String>) -> u32 {
    let Some(text) = text else { return 0 };
    let redacted = catch_redact::redact(text);
    *text = redacted.text;
    redacted.masked
}

pub(crate) fn mask_change(recorded: &mut Option<RecordedChange>) -> u32 {
    let Some(RecordedChange::Patch(hunks)) = recorded else { return 0 };
    hunks.iter_mut().map(mask).fold(0, u32::saturating_add)
}

/// Masks the secrets in a hunk's lines, read together so that a key written over several lines is
/// found. Such a key leaves one masked line in their place, and the counts follow the lines shown.
fn mask(hunk: &mut PatchHunk) -> u32 {
    let redacted = catch_redact::redact(&hunk.lines.join("\n"));
    if redacted.masked > 0 {
        hunk.lines = redacted.text.split('\n').map(str::to_owned).collect();
        let counted = |side: char| hunk.lines.iter().filter(|line| !line.starts_with(side)).count();
        hunk.old_lines = u32::try_from(counted('+')).unwrap_or(u32::MAX);
        hunk.new_lines = u32::try_from(counted('-')).unwrap_or(u32::MAX);
    }
    redacted.masked
}

#[cfg(test)]
mod tests {
    use catch_domain::{
        AgentId, DirLevel, Event, FileChange, FileConversation, FileWrite, GitEntry, LineConversation,
        LineWrite, Observation, ObservationStatus, ParsedRecord, WriteAction, WriteRecord,
    };
    use catch_store::Writer;

    use super::*;
    use crate::test_support::add_records;

    fn record(session: &str, at: i64, event: Event) -> ParsedRecord {
        ParsedRecord {
            session_id: Some(session.into()),
            at: Some(at),
            events: vec![event],
            ..Default::default()
        }
    }

    #[test]
    fn a_secret_the_user_wrote_before_a_write_is_masked_in_every_worktree() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let token = format!("ghp_{}", "a".repeat(36));
        let asked =
            |session: &str| record(session, 10, Event::Prompt { text: format!("用这个 token 重试 {token}") });
        let wrote = |session: &str, at: i64, path: &str| {
            record(session, at, Event::FileWritten { path: path.into(), action: WriteAction::Modified })
        };
        let retry = "/w/app/src/retry.rs";
        add_records(&mut writer, "s1", &[asked("s1"), wrote("s1", 11, retry), wrote("s1", 12, retry)]);
        let fix = DirLevel {
            dir: "/w/app-fix".into(),
            git: Some(GitEntry::Linked { common_dir: Some("/w/app/.git".into()) }),
            markers: Vec::new(),
            remote: None,
            remote_unread: None,
        };
        let status = ObservationStatus::Resolved;
        let observed = Observation {
            cwd: fix.dir.clone(),
            status,
            levels: vec![fix],
            issue: None,
            needs_recheck: false,
        };
        writer.put_observation(&observed, 1).unwrap();
        add_records(&mut writer, "s2", &[asked("s2"), wrote("s2", 11, "/w/app-fix/src/retry.rs")]);

        let found = masked_file_history(writer.reader(), retry).unwrap();
        let conversation = &found.history.file.conversations[0];
        let prompt = conversation.writes[0].prompt.as_deref().unwrap();
        assert!(prompt.starts_with("用这个 token 重试 "), "{prompt}");
        assert_eq!(found.history.other_worktrees.len(), 1);
        assert!(!format!("{:?}", found.history).contains("ghp_"), "{:?}", found.history);
        // The count covers the text shown: each title, and the words once for the writes they led to.
        assert_eq!(conversation.writes[1].prompt, None);
        assert_eq!(found.masked, 4);
    }

    #[test]
    fn a_secret_in_a_change_is_masked_and_a_key_over_several_lines_leaves_one() {
        let token = format!("ghp_{}", "a".repeat(36));
        // The key's edges are put together here so that the source holds no key block.
        let edge = |which: &str| format!("+-----{which} OPENSSH PRIVATE KEY-----");
        let lines = [
            " [deploy]".to_owned(),
            format!("-token = \"{token}\""),
            "+retries = 3".to_owned(),
            edge("BEGIN"),
            format!("+{}", "b3BlbnNzaC1rZXk".repeat(4)),
            edge("END"),
            " end".to_owned(),
        ];
        let mut hunk =
            PatchHunk { old_start: 4, old_lines: 3, new_start: 4, new_lines: 6, lines: lines.to_vec() };
        assert_eq!(mask(&mut hunk), 2);
        assert_eq!(
            hunk.lines,
            [" [deploy]", "-token = \"[REDACTED]\"", "+retries = 3", "+[REDACTED]", " end"]
        );
        assert_eq!((hunk.old_start, hunk.old_lines, hunk.new_start, hunk.new_lines), (4, 3, 4, 4));

        let mut clean = PatchHunk { lines: vec![" end".into()], old_lines: 1, new_lines: 1, ..hunk.clone() };
        let unchanged = clean.clone();
        assert_eq!(mask(&mut clean), 0);
        assert_eq!(clean, unchanged);
    }

    #[test]
    fn the_title_words_and_hunk_shown_for_selected_lines_are_masked_and_counted() {
        let token = format!("ghp_{}", "a".repeat(36));
        let hunk = PatchHunk {
            old_start: 1,
            old_lines: 0,
            new_start: 1,
            new_lines: 2,
            lines: vec![format!("+TOKEN = \"{token}\""), "+retries = 3".to_owned()],
        };
        let write = FileWrite {
            at: Some(1),
            change: FileChange::Modified,
            record: WriteRecord { source: "/s.jsonl".into(), seq: 1, path: "/w/a.py".into() },
            recorded: Some(RecordedChange::Patch(vec![hunk])),
            ranges: None,
            prompt: Some(format!("用 {token} 重试")),
            earlier_path: None,
        };
        let conversation = FileConversation {
            agent: AgentId("codex".into()),
            session_id: "s".into(),
            project_id: String::new(),
            title: Some(format!("token {token}")),
            writes: vec![LineWrite {
                write,
                exact: vec![2],
                ignoring_whitespace: Vec::new(),
                by_fingerprint: Vec::new(),
                matched_on: catch_domain::MatchedOn::Change,
            }],
        };
        let mut lines = LineHistory {
            conversations: vec![LineConversation { worktree: None, conversation }],
            more: 0,
            counted: 1,
            unmatched: Vec::new(),
            unread: 0,
            left_out: 0,
            other_worktrees_left_out: 0,
        };
        assert_eq!(mask_lines(&mut lines), 3);
        assert!(!format!("{lines:?}").contains("ghp_"), "{lines:?}");
    }
}
