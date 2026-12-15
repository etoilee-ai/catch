//! `catch file`: the conversations whose agents' write tools wrote a file, and apart from them
//! those that wrote it in the other working trees of its repository.

use std::path::{Component, Path, PathBuf};

use anyhow::Context;
use catch_domain::{
    FileChange, FileConversation, FileHistory, FileWrite, HunkRange, Millis, PatchHunk, RecordedChange,
};
use catch_source::SourceAdapter;
use catch_store::Reader;

use crate::complete_reads::CompleteReads;
use crate::{Outcome, format_time, project_label};

mod json;
mod lines;

pub(crate) use lines::{Lines, parse_lines};

/// What `catch file` was asked for besides the path.
pub(crate) struct Asked {
    /// Each write's change.
    pub(crate) diff: bool,
    /// Only the writes that added these lines.
    pub(crate) lines: Option<Lines>,
    pub(crate) json: bool,
}

/// Lists the file's history, or only the writes that added the lines asked for, reading changes
/// through `adapters`.
pub(crate) fn run(
    reader: &Reader,
    path: &Path,
    adapters: &[SourceAdapter],
    asked: &Asked,
    reads: &CompleteReads,
) -> anyhow::Result<Outcome> {
    let absolute = absolute(path)?;
    let path = absolute.to_str().context("Catch keeps paths as text, and this path is not valid Unicode")?;
    if let Some(lines) = asked.lines {
        return lines::run(reader, adapters, path, lines, asked, reads);
    }
    let mut found = catch_engine::file_history::masked_file_history(reader, path)?;
    if asked.diff {
        catch_engine::file_history::read_masked_changes(reader, adapters, &mut found)?;
    }
    let history = &found.history;
    let excluded = reader.excluded_dirs()?.len();
    if asked.json {
        crate::json::print(&json::History::of(history, excluded, found.masked, reads.json()))?;
    } else {
        print_history(history);
    }
    let (here, elsewhere) = (history.file.left_out, history.other_worktrees_left_out);
    for notice in notices(here, elsewhere, excluded, found.masked) {
        eprintln!("catch: {notice}");
    }
    eprintln!("catch: {}", reads.notice());
    let mut listed = std::iter::once(&history.file).chain(&history.other_worktrees);
    Ok(Outcome::of_list(listed.all(|writes| writes.conversations.is_empty())))
}

/// `path` from the current directory, with `.` and `..` resolved by name as a shell's `cd` does:
/// agents report the paths they wrote to, not where symbolic links lead.
fn absolute(path: &Path) -> anyhow::Result<PathBuf> {
    let joined = std::path::absolute(path).with_context(|| format!("cannot resolve {}", path.display()))?;
    let mut resolved = PathBuf::new();
    for component in joined.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                resolved.pop();
            }
            other => resolved.push(other),
        }
    }
    Ok(resolved)
}

/// What `catch file` did not list, so neither the user nor an agent takes the list for all of the
/// file's history (ADR-0015 §5).
fn notices(left_out: u32, left_out_elsewhere: u32, excluded_dirs: usize, masked: u32) -> Vec<String> {
    let mut notices = Vec::new();
    match left_out {
        0 => {}
        1 => notices.push("1 conversation that wrote it is archived or in a project you hid".to_owned()),
        n => notices.push(format!("{n} conversations that wrote it are archived or in projects you hid")),
    }
    match left_out_elsewhere {
        0 => {}
        1 => notices.push(
            "1 conversation that wrote it in another worktree is archived or in a project you hid".to_owned(),
        ),
        n => notices.push(format!(
            "{n} conversations that wrote it in other worktrees are archived or in projects you hid"
        )),
    }
    match excluded_dirs {
        0 => {}
        1 => notices.push(
            "conversations in the directory you excluded are not listed: Catch keeps nothing from it"
                .to_owned(),
        ),
        n => notices.push(format!(
            "conversations in the {n} directories you excluded are not listed: Catch keeps nothing from them"
        )),
    }
    if masked > 0 {
        notices.push(format!("{masked} secrets masked. Check before pasting."));
    }
    notices
}

fn print_history(history: &FileHistory) {
    let file = &history.file;
    if file.conversations.is_empty() && file.left_out == 0 {
        println!(
            "no write tool of your agents reported writing {}; Catch does not see changes made by shell commands, scripts or by hand",
            file.path
        );
    }
    print_conversations(&file.conversations);
    // A blank line parts each other worktree from what is above it, when anything is.
    let mut above = !file.conversations.is_empty() || file.left_out == 0;
    for other in history.other_worktrees.iter().filter(|other| !other.conversations.is_empty()) {
        if above {
            println!();
        }
        above = true;
        println!("in another worktree: {}", other.path);
        print_conversations(&other.conversations);
    }
}

fn print_conversations(conversations: &[FileConversation]) {
    for conversation in conversations {
        print_heading(conversation, conversation.writes.iter().rev().find_map(|write| write.at));
        for write in &conversation.writes {
            print_write(write, &change(write));
        }
    }
}

/// A conversation's line, with the time of its latest write listed, and its title under it.
fn print_heading<W>(conversation: &FileConversation<W>, latest: Option<Millis>) {
    println!(
        "{}  {}  {}  {}",
        format_time(latest),
        conversation.agent.as_str(),
        project_label(&conversation.project_id),
        conversation.session_id
    );
    if let Some(title) = &conversation.title {
        println!("  {}", one_line(title));
    }
}

/// A write as `what` says it, with the words it followed and its change when it was read, or else
/// where it changed the file when Catch keeps that.
fn print_write(write: &FileWrite, what: &str) {
    println!("  {}  {what}", format_time(write.at));
    if let Some(prompt) = &write.prompt {
        println!("    after you said: {}", one_line(prompt));
    }
    for line in write.recorded.as_ref().map(recorded).unwrap_or_default() {
        println!("    {line}");
    }
    for range in write.ranges.iter().flatten() {
        println!("    {}", changed(range));
    }
}

/// What a write did, and where the file was then when it had another path.
fn change(write: &FileWrite) -> String {
    match (&write.change, &write.earlier_path) {
        (FileChange::Created, None) => "created".to_owned(),
        (FileChange::Created, Some(at)) => format!("created at {at}"),
        (FileChange::Modified, None) => "modified".to_owned(),
        (FileChange::Modified, Some(at)) => format!("modified at {at}"),
        (FileChange::MovedFrom(from), None) => format!("moved here from {from}"),
        (FileChange::MovedTo(to), None) => format!("moved to {to}"),
        (FileChange::MovedFrom(from), Some(to)) | (FileChange::MovedTo(to), Some(from)) => {
            format!("moved from {from} to {to}")
        }
    }
}

/// A write's change as unified diff hunks, or why it cannot be shown and what to do about it.
fn recorded(change: &RecordedChange) -> Vec<String> {
    let not_shown = |why: String| vec![format!("(change not shown: {why})")];
    match change {
        RecordedChange::Patch(hunks) if hunks.is_empty() => vec!["(no lines changed)".to_owned()],
        RecordedChange::Patch(hunks) => hunks.iter().flat_map(hunk_lines).collect(),
        RecordedChange::SourceMissing => {
            not_shown("the session file that recorded it is not where Catch last read it; if the agent moved it, run catch sync and try again".to_owned())
        }
        RecordedChange::SourceUnreadable(reason) => {
            not_shown(format!("cannot read the session file that recorded it: {}", reason.as_str()))
        }
        RecordedChange::SourceChanged => not_shown(
            "the session file changed since Catch last read it; run catch sync and try again".to_owned(),
        ),
        RecordedChange::NotRecorded => not_shown("the agent did not record it".to_owned()),
    }
}

/// Where a hunk changed the file, by the lines it left in it then, and how many it added and
/// removed. A hunk that left no line is placed after the line above those it removed, as a unified
/// diff's header places it.
fn changed(range: &HunkRange) -> String {
    let lines = match range.new_lines {
        0 if range.new_start == 0 => "at the start of the file".to_owned(),
        0 => format!("after line {}", range.new_start),
        1 => format!("line {}", range.new_start),
        n => format!("lines {}-{}", range.new_start, range.new_start.saturating_add(n - 1)),
    };
    format!("{lines}: {} added, {} removed", range.added, range.removed)
}

fn hunk_lines(hunk: &PatchHunk) -> impl Iterator<Item = String> + '_ {
    let header =
        format!("@@ -{},{} +{},{} @@", hunk.old_start, hunk.old_lines, hunk.new_start, hunk.new_lines);
    std::iter::once(header).chain(hunk.lines.iter().cloned())
}

/// A message on one line, cut to a length a terminal line can show; `catch context` prints it whole.
fn one_line(text: &str) -> String {
    const LIMIT: usize = 160;
    let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
    match words.char_indices().nth(LIMIT) {
        Some((end, _)) => format!("{}…", &words[..end]),
        None => words,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_is_found_from_the_current_directory_by_name() {
        let here = std::env::current_dir().unwrap();
        assert_eq!(absolute(Path::new("src/./a/../retry.rs")).unwrap(), here.join("src").join("retry.rs"));
    }

    #[test]
    fn a_write_at_a_path_the_file_had_before_says_where_it_was() {
        let write = |change: FileChange, earlier: Option<&str>| FileWrite {
            at: None,
            change,
            record: catch_domain::WriteRecord { source: "/s.jsonl".into(), seq: 0, path: "/w/a.rs".into() },
            recorded: None,
            ranges: None,
            prompt: None,
            earlier_path: earlier.map(str::to_owned),
        };
        let said: Vec<_> = [
            write(FileChange::Created, Some("/w/old.rs")),
            write(FileChange::MovedFrom("/w/old.rs".into()), Some("/w/mid.rs")),
            write(FileChange::MovedFrom("/w/mid.rs".into()), None),
            write(FileChange::Modified, None),
        ]
        .iter()
        .map(change)
        .collect();
        assert_eq!(
            said,
            [
                "created at /w/old.rs",
                "moved from /w/old.rs to /w/mid.rs",
                "moved here from /w/mid.rs",
                "modified"
            ]
        );
    }

    #[test]
    fn a_change_shows_its_hunks_or_why_it_cannot_be_shown() {
        let hunk = PatchHunk {
            old_start: 6,
            old_lines: 1,
            new_start: 6,
            new_lines: 2,
            lines: vec![" a".into(), "+b".into()],
        };
        assert_eq!(recorded(&RecordedChange::Patch(vec![hunk])), ["@@ -6,1 +6,2 @@", " a", "+b"]);
        assert_eq!(recorded(&RecordedChange::Patch(Vec::new())), ["(no lines changed)"]);
        assert_eq!(
            recorded(&RecordedChange::SourceMissing),
            [
                "(change not shown: the session file that recorded it is not where Catch last read it; if the agent moved it, run catch sync and try again)"
            ]
        );
        assert_eq!(
            recorded(&RecordedChange::SourceChanged),
            [
                "(change not shown: the session file changed since Catch last read it; run catch sync and try again)"
            ]
        );
    }

    #[test]
    fn a_hunk_kept_only_as_its_range_says_which_lines_it_left_and_how_many_it_changed() {
        let range = |new_start, new_lines| HunkRange {
            old_start: 1,
            old_lines: 3,
            new_start,
            new_lines,
            added: new_lines,
            removed: 3,
        };
        assert_eq!(changed(&range(80, 16)), "lines 80-95: 16 added, 3 removed");
        assert_eq!(changed(&range(80, 1)), "line 80: 1 added, 3 removed");
        assert_eq!(changed(&range(4, 0)), "after line 4: 0 added, 3 removed");
        assert_eq!(changed(&range(0, 0)), "at the start of the file: 0 added, 3 removed");
    }

    #[test]
    fn a_long_message_is_cut_to_one_line() {
        assert_eq!(one_line("把重试\n改成  指数退避"), "把重试 改成 指数退避");
        let long = "很".repeat(200);
        assert_eq!(one_line(&long).chars().count(), 161);
        assert!(one_line(&long).ends_with('…'));
    }

    #[test]
    fn what_a_file_lookup_left_out_is_said() {
        assert!(notices(0, 0, 0, 0).is_empty());
        assert_eq!(
            notices(2, 3, 2, 3),
            [
                "2 conversations that wrote it are archived or in projects you hid",
                "3 conversations that wrote it in other worktrees are archived or in projects you hid",
                "conversations in the 2 directories you excluded are not listed: Catch keeps nothing from them",
                "3 secrets masked. Check before pasting.",
            ]
        );
        assert_eq!(
            notices(1, 1, 1, 0),
            [
                "1 conversation that wrote it is archived or in a project you hid",
                "1 conversation that wrote it in another worktree is archived or in a project you hid",
                "conversations in the directory you excluded are not listed: Catch keeps nothing from it",
            ]
        );
    }
}
