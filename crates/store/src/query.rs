//! What lists and search read.

use catch_domain::{AgentId, Counted, Message, Millis, Sender, SessionPage, SessionSummary};
use rusqlite::{Row, params};

use crate::{Reader, Result};

/// What one agent's sources hold in the archive and the index.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourceCounts {
    pub agent: AgentId,
    pub files: u32,
    pub sessions: u32,
    /// The agent versions that wrote its conversations, most conversations first.
    pub versions: Vec<Counted>,
    /// Records of types the adapter does not know that may belong to a conversation (PRD FR-08),
    /// most frequent first.
    pub unknown_records: Vec<Counted>,
    /// Unknown records whose structure keeps them out of the conversation (ADR-0014), most
    /// frequent first.
    pub unknown_metadata: Vec<Counted>,
}

pub(crate) const SESSION_COLUMNS: &str = "s.agent, s.session_id, coalesce(s.project_id, ''), s.cwd, s.first_prompt,
    s.last_message, s.last_sender, s.turn_count, s.started_at, s.updated_at,
    (SELECT count(DISTINCT w.path) FROM idx.file_write w WHERE w.agent = s.agent AND w.session_id = s.session_id),
    s.archived, EXISTS(SELECT 1 FROM idx.image_prompt i WHERE i.agent = s.agent AND i.session_id = s.session_id),
    s.source_title,
    CASE WHEN s.project_id = '?' THEN
      (SELECT json_extract(o.data, '$.issue') FROM observation o WHERE o.cwd = s.cwd) END";
pub(crate) const SESSION_COLUMN_COUNT: usize = 15;

pub(crate) fn session_sql() -> String {
    format!("SELECT {SESSION_COLUMNS} FROM idx.visible_session s WHERE s.agent = ?1 AND s.session_id = ?2")
}

pub(crate) fn session(row: &Row<'_>) -> rusqlite::Result<SessionSummary> {
    let sender: Option<String> = row.get(6)?;
    Ok(SessionSummary {
        grouping_issue: row
            .get::<_, Option<String>>(14)?
            .map(|text| {
                serde_json::from_str(&text).map_err(|err| {
                    rusqlite::Error::FromSqlConversionFailure(14, rusqlite::types::Type::Text, Box::new(err))
                })
            })
            .transpose()?,
        agent: AgentId(row.get(0)?),
        session_id: row.get(1)?,
        project_id: row.get(2)?,
        cwd: row.get(3)?,
        first_prompt: row.get(4)?,
        last_message: row.get(5)?,
        last_sender: sender.map(|s| if s == "user" { Sender::User } else { Sender::Agent }),
        turn_count: row.get(7)?,
        started_at: row.get(8)?,
        updated_at: row.get(9)?,
        files_changed: row.get(10)?,
        archived: row.get(11)?,
        has_user_image: row.get::<_, bool>(12)?.then_some(true),
        source_title: row.get(13)?,
    })
}

/// The last path component of a project root; empty for unclassified sessions.
pub(crate) fn project_name(id: &str) -> String {
    id.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or_default().to_owned()
}

impl Reader {
    /// When the first conversation of `project_id` (`""` for unclassified ones) started, archived
    /// ones included since they did take place, and the user's first words in the earliest
    /// conversation not archived that has any, which say what the project is for where its
    /// conversations are shown.
    pub fn project_beginning(&self, project_id: &str) -> Result<(Option<Millis>, Option<String>)> {
        Ok(self.conn.query_row(
            "SELECT (SELECT min(s.started_at) FROM idx.visible_session s WHERE coalesce(s.project_id, '') = ?1),
               (SELECT s.first_prompt FROM idx.visible_session s
                WHERE coalesce(s.project_id, '') = ?1 AND s.first_prompt IS NOT NULL AND NOT s.archived
                ORDER BY s.started_at NULLS LAST, s.agent, s.session_id LIMIT 1)",
            params![project_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?)
    }

    /// Up to `limit` sessions, most recently active first, and how many there are in all; only
    /// those of `project_id` when given, otherwise those of projects the user did not hide, only
    /// those of `agent` when given, and archived ones only with `archived`. One query gives both,
    /// so they describe the same moment.
    pub fn sessions(
        &self,
        project_id: Option<&str>,
        agent: Option<&str>,
        archived: bool,
        limit: u32,
    ) -> Result<SessionPage> {
        let mut stmt = self.conn.prepare(&crate::query_sql::sessions(project_id, agent))?;
        let mut total = 0;
        let rows = stmt.query_map(params![project_id, agent, archived, limit], |row| {
            Ok((session(row)?, row.get::<_, u32>(SESSION_COLUMN_COUNT)?))
        })?;
        let mut sessions = Vec::new();
        for row in rows {
            let (summary, count) = row?;
            total = count;
            sessions.push(summary);
        }
        Ok(SessionPage { sessions, total })
    }

    /// One conversation, or `None` when the index does not know it.
    pub fn session(&self, agent: &str, session_id: &str) -> Result<Option<SessionSummary>> {
        let mut stmt = self.conn.prepare(&session_sql())?;
        Ok(stmt.query_map(params![agent, session_id], session)?.next().transpose()?)
    }

    /// The last `turns` turns of a conversation's main thread in order: each prompt of the user
    /// and what followed it. Sub-agents' threads are left out.
    pub fn recent_turns(&self, agent: &str, session_id: &str, turns: u32) -> Result<Vec<Message>> {
        let mut stmt = self.conn.prepare(crate::query_sql::RECENT_TURNS)?;
        let rows = stmt.query_map(params![agent, session_id, turns], |row| {
            let sender: String = row.get(0)?;
            Ok(Message {
                sender: if sender == "user" { Sender::User } else { Sender::Agent },
                text: row.get(1)?,
                at: row.get(2)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The files a conversation created or modified, each once, in the order first written: by the
    /// time of each one's first write, across the main thread's and sub-agents' files. Writes
    /// without a time come after those with one, in the order they were read.
    pub fn files_written_in(&self, agent: &str, session_id: &str) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT path FROM (
               SELECT path, at, file_id, seq,
                      row_number() OVER (PARTITION BY path ORDER BY at IS NULL, at, file_id, seq) AS nth
               FROM idx.file_write WHERE agent = ?1 AND session_id = ?2)
             WHERE nth = 1 ORDER BY at IS NULL, at, file_id, seq",
        )?;
        let rows = stmt.query_map(params![agent, session_id], |row| row.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Conversations with activity at or after `since`, most recent first; archived ones are
    /// left out.
    pub fn sessions_since(&self, since: Millis) -> Result<Vec<SessionSummary>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {SESSION_COLUMNS} FROM idx.visible_session s WHERE s.updated_at >= ?1 AND NOT s.archived
             ORDER BY s.updated_at DESC, s.session_id"
        ))?;
        let rows = stmt.query_map(params![since], session)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Per agent with archived files.
    pub fn source_counts(&self) -> Result<Vec<SourceCounts>> {
        let mut stmt = self.conn.prepare(
            "SELECT f.agent, count(*), (SELECT count(*) FROM idx.visible_session s WHERE s.agent = f.agent)
             FROM source_file f GROUP BY f.agent ORDER BY f.agent",
        )?;
        let rows = stmt
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get(1)?, row.get(2)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut counts = Vec::new();
        for (agent, files, sessions) in rows {
            let versions = self.counted(
                "SELECT agent_version, count(*) FROM idx.visible_session
                 WHERE agent = ?1 AND agent_version IS NOT NULL GROUP BY agent_version",
                [&agent],
            )?;
            let unknown = |metadata: bool| {
                self.counted(
                    "SELECT u.record_type, count(*) FROM idx.unknown_record u
                     JOIN source_file f ON f.id = u.file_id
                     WHERE f.agent = ?1 AND u.metadata = ?2 GROUP BY u.record_type",
                    params![agent, metadata],
                )
            };
            let (unknown_records, unknown_metadata) = (unknown(false)?, unknown(true)?);
            counts.push(SourceCounts {
                agent: AgentId(agent),
                files,
                sessions,
                versions,
                unknown_records,
                unknown_metadata,
            });
        }
        Ok(counts)
    }

    /// The (name, count) rows `sql` groups, most frequent first.
    fn counted(&self, sql: &str, params: impl rusqlite::Params) -> Result<Vec<Counted>> {
        let mut stmt = self.conn.prepare(&format!("SELECT * FROM ({sql}) ORDER BY 2 DESC, 1"))?;
        let rows = stmt.query_map(params, |row| Ok(Counted { name: row.get(0)?, count: row.get(1)? }))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use catch_domain::{Cursor, Event, FileRole, Fingerprint, ParsedRecord, ProjectAssignment, WriteAction};

    use crate::{FileKey, Writer};

    pub(crate) fn cursor() -> Cursor {
        Cursor {
            offset: 1,
            fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
            size: 1,
            modified: 0,
            compressed: false,
        }
    }

    pub(crate) fn record(at: i64, event: Event) -> ParsedRecord {
        ParsedRecord {
            session_id: Some("s1".into()),
            at: Some(at),
            cwd: Some("/work/app".into()),
            events: vec![event],
            ..Default::default()
        }
    }

    /// Archives records for one file of session `s1` and indexes them as the engine would.
    pub(crate) fn index(writer: &mut Writer, path: &str, role: FileRole, records: &[ParsedRecord]) {
        index_for(writer, "claude-code", path, role, records);
    }

    fn index_for(writer: &mut Writer, agent: &str, path: &str, role: FileRole, records: &[ParsedRecord]) {
        let lines: Vec<String> = records.iter().map(|_| "{}".to_owned()).collect();
        writer.append(FileKey { agent, path }, role, &cursor(), &lines, 1).unwrap();
        for work in writer.reader().pending_index_work().unwrap() {
            let parsed: Vec<(u64, ParsedRecord)> = (work.from_seq..).zip(records.iter().cloned()).collect();
            let next = work.from_seq + parsed.len() as u64;
            writer.apply_index(&work, &parsed, next).unwrap();
        }
    }

    #[test]
    fn sessions_show_the_first_prompt_and_last_message_of_the_main_file() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let prompt = |text: &str| Event::Prompt { text: text.into() };
        index(
            &mut writer,
            "/s1.jsonl",
            FileRole::Main,
            &[
                record(10, prompt("修复登录页在 Safari 上的白屏")),
                record(20, Event::Reply { text: "已修复".into() }),
            ],
        );
        index(
            &mut writer,
            "/s1/subagents/agent-a.jsonl",
            FileRole::Sidechain,
            &[record(30, prompt("子任务说明"))],
        );
        let app = ProjectAssignment::Project { root: "/work/app".into() };
        writer.set_projects(&[("claude-code".into(), "s1".into(), app)]).unwrap();

        let reader = writer.reader();
        let page = reader.sessions(None, None, false, 10).unwrap();
        assert_eq!(page.total, 1);
        let sessions = page.sessions;
        assert_eq!(sessions.len(), 1);
        let s = &sessions[0];
        assert_eq!(s.first_prompt.as_deref(), Some("修复登录页在 Safari 上的白屏"));
        assert_eq!(s.last_message.as_deref(), Some("已修复"));
        assert_eq!((s.turn_count, s.started_at, s.updated_at), (1, Some(10), Some(20)));
        assert_eq!(reader.projects().unwrap()[0].name, "app");
        assert_eq!(reader.session("claude-code", "s1").unwrap().as_ref(), Some(s));
        assert_eq!(reader.session("claude-code", "s2").unwrap(), None);

        let hits = reader.search("登录", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].highlights, [(2, 4)]);
        assert!(reader.search("子任务", 10).unwrap().is_empty(), "sub-agent prompts are not the user's");
        assert_eq!(reader.search("safari 白屏", 10).unwrap().len(), 1);
        // A single character at the end of a run, and CJK right after Latin text.
        assert_eq!(reader.search("屏", 10).unwrap().len(), 1);
        assert_eq!(reader.search("Safari上", 10).unwrap().len(), 1);
    }

    #[test]
    fn a_limited_list_still_reports_the_total() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        for (path, id) in [("/a.jsonl", "a"), ("/b.jsonl", "b"), ("/c.jsonl", "c")] {
            let mut first = record(10, Event::Prompt { text: id.into() });
            first.session_id = Some(id.into());
            index(&mut writer, path, FileRole::Main, &[first]);
        }
        let page = writer.reader().sessions(None, None, false, 2).unwrap();
        assert_eq!((page.sessions.len(), page.total), (2, 3));
    }

    #[test]
    fn a_list_of_one_agent_counts_only_its_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        for (agent, id) in [("claude-code", "a"), ("codex", "b"), ("codex", "c")] {
            let mut first = record(10, Event::Prompt { text: id.into() });
            first.session_id = Some(id.into());
            index_for(&mut writer, agent, &format!("/{id}.jsonl"), FileRole::Main, &[first]);
        }
        let page = writer.reader().sessions(None, Some("codex"), false, 1).unwrap();
        assert_eq!((page.sessions.len(), page.total), (1, 2));
        assert_eq!(page.sessions[0].agent.as_str(), "codex");
        assert_eq!(writer.reader().sessions(None, Some("gemini"), false, 10).unwrap().total, 0);
    }

    #[test]
    fn each_written_file_is_listed_once_at_its_last_write() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let wrote = |at, path: &str, action| record(at, Event::FileWritten { path: path.into(), action });
        let said = |at, text: &str| record(at, Event::Prompt { text: text.into() });
        index(
            &mut writer,
            "/s1.jsonl",
            FileRole::Main,
            &[
                said(5, "写一份报告"),
                wrote(10, "/work/app/report.md", WriteAction::Created),
                said(25, "结论改短一点"),
                wrote(30, "/work/app/report.md", WriteAction::Modified),
                wrote(20, "/work/app/src/main.rs", WriteAction::Modified),
            ],
        );
        let app = ProjectAssignment::Project { root: "/work/app".into() };
        writer.set_projects(&[("claude-code".into(), "s1".into(), app)]).unwrap();

        let reader = writer.reader();
        let files = reader.written_files(Some("/work/app")).unwrap();
        let summary: Vec<_> =
            files.iter().map(|f| (f.path.as_str(), f.at, f.created, f.prompt.as_deref())).collect();
        // Each write goes with what the user had said last before it.
        assert_eq!(
            summary,
            [
                ("/work/app/report.md", Some(30), true, Some("结论改短一点")),
                ("/work/app/src/main.rs", Some(20), false, Some("写一份报告")),
            ]
        );
        assert!(reader.written_files(Some("/elsewhere")).unwrap().is_empty());
        assert_eq!(reader.sessions(None, None, false, 10).unwrap().sessions[0].files_changed, 2);
        assert_eq!(reader.written_files(None).unwrap().len(), 2);

        // A hidden project's files leave the list of every file, as its conversations leave theirs.
        let hidden = catch_domain::ProjectEdit { hidden: true, ..Default::default() };
        writer.edit_project("/work/app", &hidden).unwrap();
        assert!(writer.reader().written_files(None).unwrap().is_empty());
    }

    #[test]
    fn recent_turns_start_at_a_prompt_and_leave_sub_agents_out() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let prompt = |at, text: &str| record(at, Event::Prompt { text: text.into() });
        let reply = |at, text: &str| record(at, Event::Reply { text: text.into() });
        index(
            &mut writer,
            "/s1.jsonl",
            FileRole::Main,
            &[
                prompt(1, "一"),
                reply(2, "one"),
                prompt(3, "二"),
                reply(4, "two"),
                prompt(5, "三"),
                reply(6, "three"),
            ],
        );
        index(&mut writer, "/s1/subagents/agent-a.jsonl", FileRole::Sidechain, &[prompt(7, "子任务")]);
        let wrote = record(8, Event::FileWritten { path: "/w/a.md".into(), action: WriteAction::Created });
        index(&mut writer, "/s1b.jsonl", FileRole::Main, &[wrote.clone(), wrote]);

        let reader = writer.reader();
        let texts: Vec<_> =
            reader.recent_turns("claude-code", "s1", 2).unwrap().into_iter().map(|m| m.text).collect();
        assert_eq!(texts, ["二", "two", "三", "three"]);
        assert_eq!(reader.recent_turns("claude-code", "s1", 9).unwrap().len(), 6);
        assert_eq!(reader.files_written_in("claude-code", "s1").unwrap(), ["/w/a.md"]);
        assert_eq!(reader.sessions_since(6).unwrap().len(), 1);
        assert!(reader.sessions_since(9).unwrap().is_empty());
        assert_eq!(reader.session("claude-code", "s1").unwrap().map(|s| s.session_id), Some("s1".into()));
    }

    #[test]
    fn files_written_in_follow_each_files_first_write_in_time() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let wrote = |at, path: &str| {
            record(at, Event::FileWritten { path: path.into(), action: WriteAction::Modified })
        };
        let untimed = ParsedRecord { at: None, ..wrote(0, "/w/e.md") };
        // The sub-agent's file is read after the main one, yet it wrote c.md first.
        let main = [wrote(200, "/w/d.md"), untimed, wrote(300, "/w/c.md")];
        index(&mut writer, "/s1.jsonl", FileRole::Main, &main);
        index(&mut writer, "/s1/subagents/agent-a.jsonl", FileRole::Sidechain, &[wrote(100, "/w/c.md")]);
        assert_eq!(
            writer.reader().files_written_in("claude-code", "s1").unwrap(),
            ["/w/c.md", "/w/d.md", "/w/e.md"]
        );
    }

    #[test]
    fn a_new_file_version_replaces_its_index_rows() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        index(
            &mut writer,
            "/s1.jsonl",
            FileRole::Main,
            &[record(10, Event::Prompt { text: "旧的说法".into() })],
        );
        let key = FileKey { agent: "claude-code", path: "/s1.jsonl" };
        writer.replace(key, FileRole::Main, &cursor(), &["{}".to_owned()], 1).unwrap();
        let work = writer.reader().pending_index_work().unwrap();
        assert!(work[0].reset);
        writer
            .apply_index(&work[0], &[(0, record(11, Event::Prompt { text: "新的说法".into() }))], 1)
            .unwrap();
        let reader = writer.reader();
        assert!(reader.search("旧的", 10).unwrap().is_empty());
        assert_eq!(reader.search("新的", 10).unwrap().len(), 1);
        assert_eq!(reader.sessions(None, None, false, 10).unwrap().sessions[0].turn_count, 1);
    }
}
