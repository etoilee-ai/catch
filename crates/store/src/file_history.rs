//! The conversations whose agents' write tools reported writing one file: every
//! write, where artifact lists keep only a file's latest one, the moves that brought the file to
//! its path or took it away, the writes at the paths it had before, and the writes to the same
//! file in the other working trees of its repository.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};

use catch_domain::{AgentId, FileChange, FileConversation, FileHistory, FileWrite, FileWrites, WriteRecord};
use rusqlite::params_from_iter;

use crate::paths::file_key;
use crate::renames::{EarlierPath, Move};
use crate::search::SHOWN;
use crate::worktrees::counterparts;
use crate::{Reader, Result};

/// What the user last said in the main thread of write `w`'s conversation at or before the
/// write: the request it answered, verbatim. Nothing for a write without a time.
pub(crate) const PROMPT_BEFORE_WRITE: &str = "SELECT m.text FROM idx.message m
    WHERE m.agent = w.agent AND m.session_id = w.session_id AND m.sidechain = 0
      AND m.sender = 'user' AND m.at <= w.at
    ORDER BY m.at DESC, m.file_id DESC, m.seq DESC LIMIT 1";

/// Each write to any of `spellings` stored paths and each move away from one, in time order, with
/// its conversation, whether the app keeps that conversation out of sight, the path it used, and
/// where a move brought the file from or took it to.
pub(crate) fn writes_sql(spellings: usize) -> String {
    let placeholders = (1..=spellings).map(|n| format!("?{n}")).collect::<Vec<_>>().join(", ");
    format!(
        "SELECT w.agent, w.session_id, coalesce(s.project_id, ''), coalesce(s.source_title, s.first_prompt),
           w.at, w.action, w.prompt, s.archived OR NOT ({SHOWN}), w.path, w.moved_from, w.moved_to,
           f.path, w.seq
         FROM (
           SELECT w.agent, w.session_id, w.at, w.action, w.path, w.file_id, w.seq,
             ({PROMPT_BEFORE_WRITE}) AS prompt,
             (SELECT m.from_path FROM idx.file_move m
              WHERE m.file_id = w.file_id AND m.seq = w.seq AND m.to_path = w.path) AS moved_from,
             NULL AS moved_to
           FROM idx.file_write w WHERE w.path IN ({placeholders})
           UNION ALL
           SELECT w.agent, w.session_id, w.at, 'moved', w.from_path, w.file_id, w.seq,
             ({PROMPT_BEFORE_WRITE}), NULL, w.to_path
           FROM idx.file_move w WHERE w.from_path IN ({placeholders})
         ) w
         JOIN idx.visible_session s ON s.agent = w.agent AND s.session_id = w.session_id
         JOIN source_file f ON f.id = w.file_id
         ORDER BY w.at IS NULL, w.at, w.file_id, w.seq"
    )
}

impl Reader {
    /// The conversations whose write tools reported writing or moving `path`, or writing the file
    /// at a path it had before moves brought it there, and apart from them those that did so in
    /// the other working trees of its repository, with paths compared as the platform's file
    /// systems compare them. Archived conversations and those of hidden projects are only counted,
    /// as the app keeps them out of sight.
    pub fn file_history(&self, path: &str) -> Result<FileHistory> {
        // `path` first, then its counterparts, each with the paths it had before.
        let mut keys = vec![file_key(path)];
        keys.extend(counterparts(path, &self.working_trees()?));
        let moves = self.moves()?;
        // The stored spellings of the paths and of those a move left, which they may have had.
        let candidates: HashSet<&str> =
            keys.iter().map(String::as_str).chain(moves.iter().map(Move::from)).collect();
        let mut stored =
            self.conn.prepare("SELECT path FROM idx.file_write UNION SELECT from_path FROM idx.file_move")?;
        let mut by_key: HashMap<String, Vec<String>> = HashMap::new();
        for spelling in stored.query_map([], |row| row.get::<_, String>(0))? {
            let spelling = spelling?;
            let key = file_key(&spelling);
            if candidates.contains(key.as_str()) {
                by_key.entry(key).or_default().push(spelling);
            }
        }
        let earlier = self.earlier_paths(&keys, &moves, &by_key)?;
        let wanted: HashSet<&str> =
            keys.iter().map(String::as_str).chain(earlier.iter().flatten().map(EarlierPath::key)).collect();
        let spellings: Vec<&String> = wanted.iter().filter_map(|key| by_key.get(*key)).flatten().collect();
        let mut found: Vec<Found> = keys.iter().map(|_| Found::default()).collect();
        if !spellings.is_empty() {
            let mut writes = self.conn.prepare(&writes_sql(spellings.len()))?;
            let rows = writes.query_map(params_from_iter(spellings), |row| {
                let conversation = FileConversation {
                    agent: AgentId(row.get(0)?),
                    session_id: row.get(1)?,
                    project_id: row.get(2)?,
                    title: row.get(3)?,
                    writes: Vec::new(),
                };
                let change = match (row.get(9)?, row.get(10)?) {
                    (_, Some(to)) => FileChange::MovedTo(to),
                    (Some(from), None) => FileChange::MovedFrom(from),
                    (None, None) if row.get::<_, String>(5)? == "created" => FileChange::Created,
                    (None, None) => FileChange::Modified,
                };
                // A move away is recorded as the write where it arrived.
                let written: String = match &change {
                    FileChange::MovedTo(to) => to.clone(),
                    _ => row.get(8)?,
                };
                let record = WriteRecord { source: row.get(11)?, seq: row.get(12)?, path: written };
                let write = FileWrite {
                    at: row.get(4)?,
                    change,
                    record,
                    recorded: None,
                    ranges: None,
                    prompt: row.get(6)?,
                    earlier_path: None,
                };
                Ok((row.get::<_, String>(8)?, conversation, write, row.get::<_, bool>(7)?))
            })?;
            for row in rows {
                let (spelling, conversation, write, out_of_sight) = row?;
                let key = file_key(&spelling);
                // A move to another spelling of the file, such as a change of case where case is
                // ignored, leaves it where it was: its arrival shows the move.
                if let FileChange::MovedTo(to) = &write.change
                    && file_key(to) == key
                {
                    continue;
                }
                for (index, found) in found.iter_mut().enumerate() {
                    if keys[index] == key {
                        found.add(Some(&spelling), conversation.clone(), write.clone(), out_of_sight);
                    } else if earlier[index].iter().any(|path| path.holds(&key, write.at)) {
                        let write = FileWrite { earlier_path: Some(spelling.clone()), ..write.clone() };
                        found.add(None, conversation.clone(), write, out_of_sight);
                    }
                }
            }
        }
        let out_of_sight: HashSet<_> = found.iter().skip(1).flat_map(|other| &other.left_out).collect();
        let other_worktrees_left_out = u32::try_from(out_of_sight.len()).unwrap_or(u32::MAX);
        let mut found = found.into_iter();
        let file = found.next().unwrap_or_default().into_writes(path.to_owned());
        let mut other_worktrees: Vec<FileWrites> = found
            .filter_map(|other| {
                let spelling = other.spelling.clone()?;
                Some(other.into_writes(spelling))
            })
            .collect();
        other_worktrees.sort_by_key(|other| Reverse(other.conversations.first().and_then(latest)));
        Ok(FileHistory { file, other_worktrees, other_worktrees_left_out })
    }
}

/// The writes to one file, grouped by conversation as they are read in time order.
#[derive(Default)]
struct Found {
    /// The first spelling of its path a write used.
    spelling: Option<String>,
    conversations: Vec<FileConversation>,
    left_out: Vec<(AgentId, String)>,
}

impl Found {
    /// Adds a write, with the spelling of the file's path it used; none for a write at a path the
    /// file had before.
    fn add(
        &mut self,
        spelling: Option<&str>,
        conversation: FileConversation,
        mut write: FileWrite,
        out_of_sight: bool,
    ) {
        if self.spelling.is_none() {
            self.spelling = spelling.map(str::to_owned);
        }
        let same =
            |c: &FileConversation| c.agent == conversation.agent && c.session_id == conversation.session_id;
        if out_of_sight {
            let key = (conversation.agent, conversation.session_id);
            if !self.left_out.contains(&key) {
                self.left_out.push(key);
            }
        } else if let Some(seen) = self.conversations.iter_mut().find(|c| same(c)) {
            let said = seen.writes.iter().rev().find_map(|earlier| earlier.prompt.as_ref());
            if said == write.prompt.as_ref() {
                write.prompt = None;
            }
            seen.writes.push(write);
        } else {
            self.conversations.push(FileConversation { writes: vec![write], ..conversation });
        }
    }

    fn into_writes(mut self, path: String) -> FileWrites {
        self.conversations.sort_by_key(|c| Reverse(latest(c)));
        let left_out = u32::try_from(self.left_out.len()).unwrap_or(u32::MAX);
        FileWrites { path, conversations: self.conversations, left_out }
    }
}

/// Writes are in time order, so a conversation's latest time is its last one.
fn latest(conversation: &FileConversation) -> Option<i64> {
    conversation.writes.iter().rev().find_map(|write| write.at)
}

#[cfg(test)]
mod tests {
    use catch_domain::{
        DirLevel, Event, FileChange, FileConversation, FileRole, FileWrites, GitEntry, Observation,
        ObservationStatus, ParsedRecord, ProjectAssignment, ProjectEdit, WriteAction,
    };

    use crate::query::tests::{index, record};
    use crate::{FileKey, Writer};

    fn wrote(at: i64, path: &str, action: WriteAction) -> ParsedRecord {
        record(at, Event::FileWritten { path: path.into(), action })
    }

    fn said(at: i64, text: &str) -> ParsedRecord {
        record(at, Event::Prompt { text: text.into() })
    }

    fn in_session(session: &str, record: ParsedRecord) -> ParsedRecord {
        ParsedRecord { session_id: Some(session.into()), ..record }
    }

    #[test]
    fn every_write_to_a_file_lists_under_its_conversation_with_what_the_user_said_before_it() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let retry = "/w/app/src/retry.rs";
        let untimed = ParsedRecord { at: None, ..wrote(0, retry, WriteAction::Modified) };
        let s1 = [
            said(10, "把重试改成指数退避"),
            wrote(11, retry, WriteAction::Created),
            wrote(12, "/w/app/src/other.rs", WriteAction::Created),
            said(20, "上限改成五次"),
            wrote(21, "/w/app//src/retry.rs", WriteAction::Modified),
            untimed,
        ];
        index(&mut writer, "/s1.jsonl", FileRole::Main, &s1);
        // A sub-agent's write answers the request its main thread made, so it shares the words
        // shown with the write before it.
        index(
            &mut writer,
            "/s1/subagents/agent-a.jsonl",
            FileRole::Sidechain,
            &[said(30, "子任务"), wrote(31, retry, WriteAction::Modified)],
        );
        let s2 = [said(40, "retry 加上抖动"), wrote(41, retry, WriteAction::Modified)];
        index(&mut writer, "/s2.jsonl", FileRole::Main, &s2.map(|r| in_session("s2", r)));

        let history = writer.reader().file_history(retry).unwrap();
        assert_eq!(history.file.left_out, 0);
        let ids: Vec<_> = history.file.conversations.iter().map(|c| c.session_id.as_str()).collect();
        assert_eq!(ids, ["s2", "s1"], "the conversation with the latest write comes first");
        let s1: Vec<_> = history.file.conversations[1]
            .writes
            .iter()
            .map(|write| (write.at, write.change.clone(), write.prompt.as_deref()))
            .collect();
        assert_eq!(
            s1,
            [
                (Some(11), FileChange::Created, Some("把重试改成指数退避")),
                (Some(21), FileChange::Modified, Some("上限改成五次")),
                (Some(31), FileChange::Modified, None),
                (None, FileChange::Modified, None),
            ]
        );
        assert_eq!(history.file.conversations[1].title.as_deref(), Some("把重试改成指数退避"));
        assert!(writer.reader().file_history("/w/app/src/none.rs").unwrap().file.conversations.is_empty());
    }

    fn moved(at: i64, from: &str, to: &str) -> ParsedRecord {
        let events = vec![
            Event::FileWritten { path: to.into(), action: WriteAction::Created },
            Event::FileMoved { from: from.into(), to: to.into() },
        ];
        ParsedRecord { events, ..record(at, Event::Interrupted) }
    }

    #[test]
    fn a_moved_file_lists_what_was_written_to_it_at_each_path_it_had() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let (old, mid, new) = ("/w/app/src/old.rs", "/w/app/src/mid.rs", "/w/app/src/retry.rs");
        // The file the move to `mid` replaced is another file.
        index(
            &mut writer,
            "/s0.jsonl",
            FileRole::Main,
            &[in_session("s0", wrote(5, mid, WriteAction::Created))],
        );
        let s1 = [
            said(10, "写 old"),
            wrote(11, old, WriteAction::Created),
            said(20, "把 old 改名为 mid"),
            moved(21, old, mid),
        ];
        index(&mut writer, "/s1.jsonl", FileRole::Main, &s1);
        let s2 = [said(30, "改名为 retry"), moved(31, mid, new), wrote(32, new, WriteAction::Modified)];
        index(&mut writer, "/s2.jsonl", FileRole::Main, &s2.map(|r| in_session("s2", r)));
        // So is a later file at the old path.
        let s3 = [said(40, "再建一个 old"), wrote(41, old, WriteAction::Created)];
        index(&mut writer, "/s3.jsonl", FileRole::Main, &s3.map(|r| in_session("s3", r)));

        let changes = |path: &str| {
            let history = writer.reader().file_history(path).unwrap();
            let conversations = history.file.conversations.iter();
            let writes = |c: &FileConversation| {
                c.writes.iter().map(|w| (w.at, w.change.clone(), w.earlier_path.clone())).collect()
            };
            conversations.map(|c| (c.session_id.clone(), writes(c))).collect::<Vec<(String, Vec<_>)>>()
        };
        let earlier = |path: &str| Some(path.to_owned());
        assert_eq!(
            changes(new),
            [
                (
                    "s2".into(),
                    vec![
                        (Some(31), FileChange::MovedFrom(mid.into()), None),
                        (Some(32), FileChange::Modified, None)
                    ]
                ),
                (
                    "s1".into(),
                    vec![
                        (Some(11), FileChange::Created, earlier(old)),
                        (Some(21), FileChange::MovedFrom(old.into()), earlier(mid))
                    ]
                ),
            ]
        );
        assert_eq!(
            changes(old),
            [
                ("s3".into(), vec![(Some(41), FileChange::Created, None)]),
                (
                    "s1".into(),
                    vec![
                        (Some(11), FileChange::Created, None),
                        (Some(21), FileChange::MovedTo(mid.into()), None)
                    ]
                ),
            ]
        );
        let history = writer.reader().file_history(new).unwrap();
        let prompts: Vec<_> =
            history.file.conversations[1].writes.iter().map(|w| w.prompt.as_deref()).collect();
        assert_eq!(prompts, [Some("写 old"), Some("把 old 改名为 mid")]);
    }

    #[test]
    fn a_file_created_anew_at_a_path_has_no_history_there_from_before() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let (old, new) = ("/w/app/src/old.rs", "/w/app/src/retry.rs");
        // The file at `old` that s0 wrote was deleted, which no write tool reports, before s1
        // created another one there and moved it.
        let s0 = [wrote(5, old, WriteAction::Created), wrote(6, old, WriteAction::Modified)];
        index(&mut writer, "/s0.jsonl", FileRole::Main, &s0.map(|r| in_session("s0", r)));
        index(
            &mut writer,
            "/s1.jsonl",
            FileRole::Main,
            &[wrote(10, old, WriteAction::Created), moved(20, old, new)],
        );

        let history = writer.reader().file_history(new).unwrap();
        let ids: Vec<_> = history.file.conversations.iter().map(|c| c.session_id.as_str()).collect();
        assert_eq!(ids, ["s1"]);
        assert_eq!(history.file.conversations[0].writes.len(), 2);
    }

    #[test]
    fn a_move_to_another_spelling_of_the_file_is_listed_once() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        // A repeated separator names the same file everywhere, as a change of case does on macOS
        // and Windows.
        let (from, to) = ("/w/app//src/retry.rs", "/w/app/src/retry.rs");
        index(&mut writer, "/s1.jsonl", FileRole::Main, &[moved(11, from, to)]);

        let history = writer.reader().file_history(to).unwrap();
        let writes: Vec<_> =
            history.file.conversations.iter().flat_map(|c| &c.writes).map(|w| w.change.clone()).collect();
        assert_eq!(writes, [FileChange::MovedFrom(from.into())]);
    }

    #[test]
    fn archived_conversations_and_hidden_projects_are_counted_not_listed() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let retry = "/w/app/src/retry.rs";
        index(
            &mut writer,
            "/s1.jsonl",
            FileRole::Main,
            &[said(1, "一"), wrote(2, retry, WriteAction::Created)],
        );
        let s2 = [said(3, "二"), wrote(4, retry, WriteAction::Modified)];
        index(&mut writer, "/s2.jsonl", FileRole::Main, &s2.map(|r| in_session("s2", r)));
        let s3 = [said(5, "三"), wrote(6, retry, WriteAction::Modified)];
        index(&mut writer, "/s3.jsonl", FileRole::Main, &s3.map(|r| in_session("s3", r)));
        writer.set_archived(FileKey { agent: "claude-code", path: "/s3.jsonl" }, true).unwrap();
        let project = |root: &str| ProjectAssignment::Project { root: root.into() };
        writer
            .set_projects(&[
                ("claude-code".into(), "s1".into(), project("/w/app")),
                ("claude-code".into(), "s2".into(), project("/w/secret")),
            ])
            .unwrap();
        writer.edit_project("/w/secret", &ProjectEdit { hidden: true, ..Default::default() }).unwrap();

        let history = writer.reader().file_history(retry).unwrap();
        let ids: Vec<_> = history.file.conversations.iter().map(|c| c.session_id.as_str()).collect();
        assert_eq!(ids, ["s1"]);
        assert_eq!(history.file.left_out, 2);
    }

    fn observed(cwd: &str, levels: &[(&str, Option<GitEntry>)]) -> Observation {
        let levels = levels
            .iter()
            .map(|(dir, git)| DirLevel {
                dir: (*dir).into(),
                git: git.clone(),
                markers: Vec::new(),
                remote: None,
                remote_unread: None,
            })
            .collect();
        Observation {
            cwd: cwd.into(),
            status: ObservationStatus::Resolved,
            levels,
            issue: None,
            needs_recheck: false,
        }
    }

    #[test]
    fn writes_in_the_other_worktrees_of_the_repository_are_listed_apart() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        // No conversation ran in the main working tree: its worktrees name it.
        let linked = || Some(GitEntry::Linked { common_dir: Some("/w/app/.git".into()) });
        let codex = "/h/.codex/worktrees/1a2b/app";
        writer.put_observation(&observed(codex, &[(codex, linked())]), 1).unwrap();
        let fix = [("/w/app-fix/src", None), ("/w/app-fix", linked())];
        writer.put_observation(&observed("/w/app-fix/src", &fix), 1).unwrap();
        writer
            .put_observation(&observed("/w/other", &[("/w/other", Some(GitEntry::Repository))]), 1)
            .unwrap();
        let wrote_in = |session: &str, at: i64, tree: &str| {
            let records =
                [said(at, "改重试"), wrote(at + 1, &format!("{tree}/src/retry.rs"), WriteAction::Modified)];
            records.map(|record| in_session(session, record))
        };
        let writes =
            [("s1", 10, "/w/app"), ("s2", 20, codex), ("s3", 30, "/w/app-fix"), ("s4", 40, "/w/other")];
        for (session, at, tree) in writes {
            index(&mut writer, &format!("/{session}.jsonl"), FileRole::Main, &wrote_in(session, at, tree));
        }
        // An archived conversation that wrote in two of the other worktrees.
        let mut s5 = wrote_in("s5", 50, codex).to_vec();
        s5.push(in_session("s5", wrote(52, "/w/app-fix/src/retry.rs", WriteAction::Modified)));
        index(&mut writer, "/s5.jsonl", FileRole::Main, &s5);
        writer.set_archived(FileKey { agent: "claude-code", path: "/s5.jsonl" }, true).unwrap();

        let listed = |writes: &FileWrites| {
            let ids: Vec<_> = writes.conversations.iter().map(|c| c.session_id.clone()).collect();
            (writes.path.clone(), ids, writes.left_out)
        };
        let history = writer.reader().file_history("/w/app/src/retry.rs").unwrap();
        assert_eq!(listed(&history.file), ("/w/app/src/retry.rs".into(), vec!["s1".into()], 0));
        // The other repository's file at the same relative path is another file.
        assert_eq!(
            history.other_worktrees.iter().map(listed).collect::<Vec<_>>(),
            [
                ("/w/app-fix/src/retry.rs".into(), vec!["s3".into()], 1),
                (format!("{codex}/src/retry.rs"), vec!["s2".into()], 1),
            ]
        );
        assert_eq!(
            history.other_worktrees_left_out, 1,
            "one conversation, however many worktrees it wrote in"
        );
        let from_codex = writer.reader().file_history(&format!("{codex}/src/retry.rs")).unwrap();
        assert_eq!(listed(&from_codex.file), (format!("{codex}/src/retry.rs"), vec!["s2".into()], 1));
        let others: Vec<_> = from_codex.other_worktrees.iter().map(|other| other.path.as_str()).collect();
        assert_eq!(others, ["/w/app-fix/src/retry.rs", "/w/app/src/retry.rs"]);
        assert_eq!(from_codex.other_worktrees_left_out, 1);
    }
}
