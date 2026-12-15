use catch_domain::{FileWrites, HunkRange, WriteRecord};

use super::*;

/// The lines the changes read in `history` added, with no write fingerprinted.
fn added_by_changes(history: &FileHistory, selection: &LineSelection, with_hunks: bool) -> LineHistory {
    added_lines(history, &Fingerprints::new(), selection, with_hunks)
}

fn hunk(new_start: u32, lines: &[&str]) -> PatchHunk {
    let side = |skip: char| u32::try_from(lines.iter().filter(|l| !l.starts_with(skip)).count()).unwrap();
    let lines = lines.iter().map(|line| (*line).to_owned()).collect();
    PatchHunk { old_start: new_start, old_lines: side('+'), new_start, new_lines: side('-'), lines }
}

fn write(at: i64, prompt: Option<&str>, recorded: RecordedChange) -> FileWrite {
    FileWrite {
        at: Some(at),
        change: FileChange::Modified,
        record: WriteRecord { source: "/s.jsonl".into(), seq: at, path: "/w/a.rs".into() },
        recorded: Some(recorded),
        ranges: None,
        prompt: prompt.map(str::to_owned),
        earlier_path: None,
    }
}

fn patch(hunks: Vec<PatchHunk>) -> RecordedChange {
    RecordedChange::Patch(hunks)
}

fn conversation(session: &str, writes: Vec<FileWrite>) -> FileConversation {
    FileConversation {
        agent: AgentId("codex".into()),
        session_id: session.into(),
        project_id: String::new(),
        title: None,
        writes,
    }
}

fn history(conversations: Vec<FileConversation>) -> FileHistory {
    FileHistory {
        file: FileWrites { path: "/w/a.rs".into(), conversations, left_out: 0 },
        other_worktrees: Vec::new(),
        other_worktrees_left_out: 0,
    }
}

fn selection(first: u32, lines: &[&str]) -> LineSelection {
    LineSelection { first, lines: lines.iter().map(|line| (*line).to_owned()).collect() }
}

fn found(lines: &LineHistory) -> Vec<(&str, Vec<u32>, Vec<u32>)> {
    let writes = lines
        .conversations
        .iter()
        .flat_map(|c| c.conversation.writes.iter().map(|w| (c.conversation.session_id.as_str(), w)));
    writes.map(|(session, w)| (session, w.exact.clone(), w.ignoring_whitespace.clone())).collect()
}

#[test]
fn writes_that_added_the_lines_exactly_with_other_whitespace_or_in_part_are_told_apart() {
    let selected = selection(10, &["fn retry() {", "    backoff(2);", "}"]);
    let exact = hunk(10, &[" use x;", "+fn retry() {", "+    backoff(2);", "+}"]);
    let indented = hunk(4, &["+  fn retry() {", "+      backoff(2);", "+  }"]);
    let changed = hunk(10, &[" fn retry() {", "-    backoff(1);", "+    backoff(2);", " }"]);
    let unrelated = hunk(1, &["+fn other() {}"]);
    let lines = added_by_changes(
        &history(vec![
            conversation("partly", vec![write(3, None, patch(vec![changed]))]),
            conversation("none", vec![write(4, None, patch(vec![unrelated]))]),
            conversation("indented", vec![write(2, None, patch(vec![indented]))]),
            conversation("exact", vec![write(1, None, patch(vec![exact]))]),
        ]),
        &selected,
        false,
    );
    // The line a hunk kept is not one it added: `changed` added only the call.
    assert_eq!(
        found(&lines),
        [
            ("exact", vec![10, 11, 12], vec![]),
            ("indented", vec![], vec![10, 11, 12]),
            ("partly", vec![11], vec![])
        ]
    );
    assert_eq!((lines.counted, lines.unmatched.as_slice(), lines.more, lines.unread), (3, &[][..], 0, 0));
}

/// What the archive keeps of `hunks`, the change of `write`, as an adapter writes it and the
/// query reads it.
fn fingerprinted(write: &FileWrite, hunks: Vec<PatchHunk>) -> Fingerprints {
    let mut record = serde_json::Map::new();
    catch_source::fingerprint::set(&mut record, &[(write.record.path.clone(), hunks)]);
    let (_, kept) = catch_source::fingerprint::read(&serde_json::Value::Object(record).to_string()).remove(0);
    Fingerprints::from([((AgentId("codex".into()), write.record.clone()), Fingerprint::Kept(kept))])
}

/// The marker of each line of `hunks`, the change of `write`, as an archive written before
/// fingerprints keeps them.
fn marked(write: &FileWrite, hunks: &[PatchHunk]) -> Fingerprints {
    let marked = hunks.iter().map(|hunk| MarkedHunk {
        old_start: hunk.old_start,
        old_lines: hunk.old_lines,
        new_start: hunk.new_start,
        new_lines: hunk.new_lines,
        lines: hunk.lines.iter().map(|line| marker_hash_of(line)).collect(),
    });
    Fingerprints::from([(
        (AgentId("codex".into()), write.record.clone()),
        Fingerprint::Markers(marked.collect()),
    )])
}

#[test]
fn a_write_whose_change_cannot_be_read_adds_the_same_lines_by_its_fingerprint() {
    let calc = hunk(6, &["     return a - b", "+", "+", "+def subtract(a, b):", "+    return a - b"]);
    let selected = selection(
        5,
        &["def sub(a, b):", "    return a - b", "", "", "def subtract(a, b):", "  return a - b"],
    );
    let read = added_by_changes(
        &history(vec![conversation("s", vec![write(1, None, patch(vec![calc.clone()]))])]),
        &selected,
        false,
    );
    assert_eq!(found(&read), [("s", vec![9], vec![10])]);

    let gone = write(1, None, RecordedChange::SourceMissing);
    let fingerprints = fingerprinted(&gone, vec![calc]);
    let lines = added_lines(&history(vec![conversation("s", vec![gone])]), &fingerprints, &selected, true);
    let added = &lines.conversations[0].conversation.writes[0];
    // The kept line 6 is told from the added line 10 as on the change read; only whitespace is not.
    assert_eq!(
        (&added.exact, &added.ignoring_whitespace, &added.by_fingerprint),
        (&vec![], &vec![], &vec![9, 10])
    );
    assert_eq!((lines.unmatched, lines.unread), (read.unmatched, 0));
    // It has no hunk to show, only why its change could not be read.
    assert_eq!(added.write.recorded, Some(RecordedChange::SourceMissing));
}

#[test]
fn a_write_archived_before_fingerprints_adds_only_lines_whose_text_some_selected_line_has() {
    let calc =
        hunk(6, &["     return a - b", "-# todo", "+", "+", "+def subtract(a, b):", "+    return a - b"]);
    let lines_of = |selected: &LineSelection, recorded: RecordedChange| {
        let write = write(1, None, recorded);
        let markers = marked(&write, std::slice::from_ref(&calc));
        added_lines(&history(vec![conversation("s", vec![write])]), &markers, selected, true)
    };
    let all = selection(
        5,
        &["def sub(a, b):", "    return a - b", "", "", "def subtract(a, b):", "  return a - b"],
    );
    let read = lines_of(&all, patch(vec![calc.clone()]));
    assert_eq!(found(&read), [("s", vec![9], vec![10])]);

    // Line 6 has the text the write gave line 10, so its marker is told and matches line 10 as
    // the change read does, the kept line 6 told from it.
    let gone = lines_of(&all, RecordedChange::SourceMissing);
    assert_eq!(found(&gone), found(&read));
    let added = &gone.conversations[0].conversation.writes[0];
    assert_eq!((added.matched_on, added.by_fingerprint.as_slice()), (MatchedOn::LineMarkers, &[][..]));
    assert_eq!((&gone.unmatched, gone.unread), (&read.unmatched, 0));
    assert_eq!(added.write.recorded, Some(RecordedChange::SourceMissing));

    // Without it, no selected line tells that marker.
    let last = selection(9, &["def subtract(a, b):", "  return a - b"]);
    assert_eq!(found(&lines_of(&last, patch(vec![calc.clone()]))), [("s", vec![9], vec![10])]);
    let gone = lines_of(&last, RecordedChange::SourceMissing);
    assert_eq!((found(&gone), gone.unmatched.as_slice()), (vec![("s", vec![9], vec![])], &[10][..]));
}

#[test]
fn a_line_marker_no_selected_line_tells_is_removed_when_the_others_fill_the_new_side() {
    // A closing brace counts only next to a line with content, here across a line removed.
    let closes = PatchHunk {
        old_start: 10,
        old_lines: 2,
        new_start: 10,
        new_lines: 2,
        lines: [" fn retry() {", "-    old();", "+}", "\\ No newline at end of file"]
            .map(str::to_owned)
            .to_vec(),
    };
    let gone = write(1, None, RecordedChange::SourceMissing);
    let markers = marked(&gone, std::slice::from_ref(&closes));
    let selected = selection(10, &["fn retry() {", "}"]);
    let lines = added_lines(&history(vec![conversation("s", vec![gone])]), &markers, &selected, false);
    assert_eq!(found(&lines), [("s", vec![11], vec![])]);

    // Unknown, a line the hunk may have left ends the run instead.
    let kept_too = PatchHunk { new_lines: 3, ..closes };
    let gone = write(1, None, RecordedChange::SourceMissing);
    let markers = marked(&gone, &[kept_too]);
    let lines = added_lines(&history(vec![conversation("s", vec![gone])]), &markers, &selected, false);
    assert!(lines.conversations.is_empty(), "{lines:?}");
}

#[test]
fn a_line_a_hunk_kept_is_not_taken_for_one_it_added_across_a_line_no_marker_tells() {
    // The kept copy at line 10 is nearer the selected line than the added one past the unknown line.
    let keeps = hunk(10, &[" X", " hidden", "+X"]);
    let selected = selection(10, &["X"]);
    let read = added_by_changes(
        &history(vec![conversation("s", vec![write(1, None, patch(vec![keeps.clone()]))])]),
        &selected,
        false,
    );
    assert!(read.conversations.is_empty());
    let gone = write(1, None, RecordedChange::SourceMissing);
    let markers = marked(&gone, &[keeps]);
    let lines = added_lines(&history(vec![conversation("s", vec![gone])]), &markers, &selected, false);
    assert!(lines.conversations.is_empty(), "{lines:?}");
}

#[test]
fn punctuation_alone_or_a_line_the_hunk_kept_is_no_evidence() {
    let closes = hunk(1, &["+    }", "+}"]);
    let brace = added_by_changes(
        &history(vec![conversation("s", vec![write(1, None, patch(vec![closes]))])]),
        &selection(7, &["}", ""]),
        false,
    );
    // A blank line is not counted, matched or not.
    assert_eq!((brace.counted, brace.unmatched.as_slice()), (1, &[7][..]));
    assert!(brace.conversations.is_empty());
    // The last line a file can have is numbered as any other.
    let last = added_by_changes(&history(Vec::new()), &selection(u32::MAX, &["x"]), false);
    assert_eq!(last.unmatched, [u32::MAX]);

    // The hunk kept `return a - b` at line 6 and added another at line 10: each is taken by the
    // one nearest it, and selecting both tells the second from the first by the line above it.
    let calc = hunk(6, &["     return a - b", "+", "+", "+def subtract(a, b):", "+    return a - b"]);
    let wrote = history(vec![conversation("s", vec![write(1, None, patch(vec![calc]))])]);
    let kept = added_by_changes(&wrote, &selection(6, &["    return a - b"]), false);
    assert_eq!(kept.unmatched, [6]);
    let added = added_by_changes(&wrote, &selection(10, &["    return a - b"]), false);
    assert_eq!(found(&added), [("s", vec![10], vec![])]);
    let both = added_by_changes(&wrote, &selection(9, &["def subtract(a, b):", "    return a - b"]), false);
    assert_eq!(found(&both), [("s", vec![9, 10], vec![])]);
}

#[test]
fn runs_are_those_an_exhaustive_comparison_finds_and_blank_matches_cost_nothing_alone() {
    let every_run = |selected: &[Text<'_>], after: &[Key]| {
        let same = |i: usize, j: usize| Key::Text(selected[i].hash) == after[j];
        let mut runs = Vec::new();
        for (i, j) in (0..selected.len()).flat_map(|i| (0..after.len()).map(move |j| (i, j))) {
            if same(i, j) && (i == 0 || j == 0 || !same(i - 1, j - 1)) {
                let length = (i..selected.len()).zip(j..after.len()).take_while(|&(i, j)| same(i, j)).count();
                if (i..i + length).any(|i| selected[i].has_content()) {
                    runs.push((i, j, length));
                }
            }
        }
        runs
    };
    let cases: [(&[&str], &[&str]); 3] = [
        (&["a", "", "}", "b", "", "a", "}"], &["}", "a", "", "}", "b", "a", "}", "", "a", "", "}"]),
        (&["x", "x", "x"], &["x", "", "x", "x", "x", "x"]),
        (&["", "}", ""], &["", "}", "", "}"]),
    ];
    for (selected, after) in cases {
        let selected: Vec<_> = selected.iter().map(|line| Text::of(line)).collect();
        let after: Vec<_> = after.iter().map(|line| Key::Text(Text::of(line).hash)).collect();
        let mut runs = runs_with_content(&selected, &after);
        runs.sort_unstable();
        assert_eq!(runs, every_run(&selected, &after));
    }

    // A file of distinct lines between blank ones aligns with itself in one run, without a run
    // for each pair of blank lines.
    let lines: Vec<String> =
        (0..4000).flat_map(|n| [format!("let line_{n} = {n};"), String::new()]).collect();
    let text: Vec<_> = lines.iter().map(|line| Text::of(line)).collect();
    assert_eq!(
        runs_with_content(&text, &text.iter().map(|line| Key::Text(line.hash)).collect::<Vec<_>>()),
        [(0, 0, 8000)]
    );
}

#[test]
fn a_line_after_markers_no_selected_line_tells_is_placed_where_lines_removed_among_them_allow() {
    let lines_of = |hunk: &PatchHunk, selected: &LineSelection, recorded: RecordedChange| {
        let write = write(1, None, recorded);
        let markers = marked(&write, std::slice::from_ref(hunk));
        added_lines(&history(vec![conversation("s", vec![write])]), &markers, selected, false)
    };
    // The hunk put the added `X` at line 10 and kept the other at 12: three of the four unknown
    // lines before the kept one were removed, so it is not taken for a line further down.
    let moves = hunk(10, &["-r1", "-r2", "-r3", "+X", " u", " X"]);
    for (line, added) in [(10, vec![10]), (12, vec![])] {
        let selected = selection(line, &["X"]);
        let read = lines_of(&moves, &selected, patch(vec![moves.clone()]));
        let gone = lines_of(&moves, &selected, RecordedChange::SourceMissing);
        assert_eq!(found(&read), found(&gone));
        assert_eq!(found(&gone).into_iter().flat_map(|(_, exact, _)| exact).collect::<Vec<_>>(), added);
    }

    // Either unknown line may be the one removed, so line 11 may be the kept `X`: the markers do
    // not claim it, though the change read shows the write added it.
    let either = hunk(10, &["-old", " X", "+X", " hidden"]);
    let selected = selection(11, &["X"]);
    let read = lines_of(&either, &selected, patch(vec![either.clone()]));
    assert_eq!(found(&read), [("s", vec![11], vec![])]);
    let gone = lines_of(&either, &selected, RecordedChange::SourceMissing);
    assert_eq!((gone.conversations.len(), gone.unmatched.as_slice()), (0, &[11][..]));
}

#[test]
fn a_write_matched_on_what_the_archive_keeps_shows_where_its_hunks_that_added_lines_changed_lines() {
    let adds = hunk(3, &["-let retries = 2;", "+let retries = 3;", "+let backoff = 2;"]);
    let elsewhere = hunk(40, &[" fn other() {", "+    log();", " }"]);
    // Claude's archive keeps a marker of each line its record's hunk holds, the note that the file
    // ends without a newline included, which a hunk read from the record leaves out.
    let noted = PatchHunk {
        lines: [&adds.lines[..], &["\\ No newline at end of file".to_owned()]].concat(),
        ..adds.clone()
    };
    let selected = selection(3, &["let retries = 3;"]);
    let gone = write(1, None, RecordedChange::SourceMissing);
    let changed = HunkRange { old_start: 3, old_lines: 1, new_start: 3, new_lines: 2, added: 2, removed: 1 };
    for kept in [fingerprinted(&gone, vec![adds, elsewhere.clone()]), marked(&gone, &[noted, elsewhere])] {
        let wrote = history(vec![conversation("s", vec![gone.clone()])]);
        let ranges = |with_hunks: bool| {
            let lines = added_lines(&wrote, &kept, &selected, with_hunks);
            lines.conversations[0].conversation.writes[0].write.ranges.clone()
        };
        assert_eq!(ranges(true), Some(vec![changed]));
        assert_eq!(ranges(false), None);
    }
}

#[test]
fn conversations_past_the_limit_and_writes_whose_change_is_unread_are_counted() {
    let added = || patch(vec![hunk(1, &["+let retries = 3;"])]);
    let mut conversations: Vec<_> =
        (0..12).map(|n| conversation(&format!("s{n:02}"), vec![write(n, None, added())])).collect();
    let elsewhere =
        FileWrites { path: "/w/fix/a.rs".into(), conversations: conversations.clone(), left_out: 0 };
    let moved_away = FileWrite { change: FileChange::MovedTo("/w/b.rs".into()), ..write(20, None, added()) };
    conversations.push(conversation(
        "gone",
        vec![
            write(30, None, RecordedChange::SourceMissing),
            write(31, None, RecordedChange::NotRecorded),
            moved_away,
        ],
    ));
    let mut wrote = history(conversations);
    wrote.other_worktrees = vec![elsewhere];
    let lines = added_by_changes(&wrote, &selection(1, &["let retries = 3;"]), false);
    // Each conversation is listed in both worktrees it wrote the file in, and counted once.
    let listed: Vec<_> = lines.conversations.iter().map(|c| c.conversation.session_id.as_str()).collect();
    assert_eq!(listed.len(), 2 * LINE_CONVERSATIONS);
    // The latest of those that added as much comes first.
    assert_eq!(listed[..2], ["s11", "s11"]);
    assert_eq!(lines.conversations[1].worktree.as_deref(), Some("/w/fix/a.rs"));
    // A move away is not counted: it changed a file that is elsewhere now.
    assert_eq!((lines.more, lines.unread), (2, 2));
}

#[test]
fn each_write_shown_keeps_the_words_it_followed_and_with_hunks_the_hunks_that_added_lines() {
    let added = hunk(5, &["+let retries = 3;"]);
    let other = hunk(40, &["+fn unrelated() {}"]);
    let writes = vec![
        write(1, Some("先加一个函数"), patch(vec![other.clone()])),
        write(2, None, patch(vec![other.clone(), added.clone()])),
        write(3, None, patch(vec![added.clone()])),
        FileWrite { at: None, ..write(4, None, patch(vec![added.clone()])) },
    ];
    let mut wrote = history(Vec::new());
    wrote.other_worktrees = vec![FileWrites {
        path: "/w/fix/a.rs".into(),
        conversations: vec![conversation("s", writes)],
        left_out: 0,
    }];
    let lines = added_by_changes(&wrote, &selection(5, &["let retries = 3;"]), true);
    let found = &lines.conversations[0];
    assert_eq!(found.worktree.as_deref(), Some("/w/fix/a.rs"));
    let shown: Vec<_> = found.conversation.writes.iter().map(|w| w.write.prompt.as_deref()).collect();
    // The first write that added the line shows the words before it; a write without a time
    // has none.
    assert_eq!(shown, [Some("先加一个函数"), None, None]);
    assert_eq!(found.conversation.writes[0].write.recorded, Some(patch(vec![added])));
    let without = added_by_changes(&wrote, &selection(5, &["let retries = 3;"]), false);
    assert_eq!(without.conversations[0].conversation.writes[0].write.recorded, None);
}
