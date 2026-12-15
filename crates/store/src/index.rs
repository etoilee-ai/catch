//! The index catches up with the archive file by file, tracking (file, version, next record) so
//! that a rewritten tail block or a new file version is handled without block ids (ADR-0001 §3).

use catch_domain::{Event, FileRole, ParsedRecord, ProjectAssignment, WriteAction};
use rusqlite::{OptionalExtension, Transaction, params};

use crate::archive::{corrupt, role_from};
use crate::{Reader, Result, Writer, fts};

mod apply;
pub use apply::IndexFacts;

/// Which sessions a grouping covers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GroupScope {
    /// Those without a project yet, such as what a batch of an import added.
    New,
    /// Those too whose working directory's observation was not final: once at a sync's end.
    NewAndUnresolved,
    /// Every session: the user changed how projects are put together.
    All,
}

/// The grouping input retains the prior root so an incomplete retry cannot undo user decisions
/// about an ancestor project when the conversation ran in a subdirectory.
#[derive(Debug)]
pub struct GroupingSession {
    pub agent: String,
    pub session_id: String,
    pub cwd: Option<String>,
    pub previous_project: Option<String>,
    /// The repository's remote URL as the agent recorded it.
    pub repository_url: Option<String>,
    /// The conversation of the same agent this one was forked from.
    pub forked_from: Option<String>,
}

/// An archived file whose index lags behind.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexWork {
    pub file_id: i64,
    pub agent: String,
    pub path: String,
    pub role: FileRole,
    pub version: i64,
    /// First record not yet indexed.
    pub from_seq: u64,
    /// How many records the archive holds of this version; the index lacks those from `from_seq`.
    pub record_count: u64,
    /// The file has a new version; its old index rows go first.
    pub reset: bool,
    /// The index read the file before and parses it again from its start, as after a new parser
    /// version (progress version -1); until then the rows of the earlier parse stay.
    pub reparse: bool,
    /// Learnt from an earlier batch of this file.
    pub session_id: Option<String>,
}

impl Reader {
    /// Recorded indirect dependencies for conversations still awaiting a project identity.
    pub fn grouping_issues(&self) -> Result<Vec<catch_domain::GroupingIssue>> {
        let mut stmt = self.conn.prepare("SELECT DISTINCT json_extract(o.data, '$.issue') FROM idx.visible_session s JOIN observation o ON o.cwd = s.cwd WHERE s.project_id = ?1 AND NOT s.archived AND json_extract(o.data, '$.issue') IS NOT NULL")?;
        let rows = stmt.query_map([catch_domain::PENDING_PROJECT_ID], |row| row.get::<_, String>(0))?;
        rows.map(|row| serde_json::from_str(&row?).map_err(crate::archive::corrupt)).collect()
    }

    /// Working directories of visible conversations, including indirect Git dependencies outside
    /// protected folders. A permission change must refresh those dependents too.
    pub fn grouping_directories(&self) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare("SELECT DISTINCT cwd FROM idx.visible_session s WHERE cwd IS NOT NULL AND NOT s.archived AND NOT EXISTS (SELECT 1 FROM settings.project_edit e WHERE e.project_id = s.project_id AND e.hidden)")?;
        Ok(stmt.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?)
    }

    /// The archived files whose index lags behind, the most recent conversation's first, as the
    /// index last saw it, so that parsing a long history again reaches what the user worked on
    /// lately first. A conversation's files keep the order the archive took them in, as its first
    /// main file sets its facts; files the index never read come last, in that order too.
    pub fn pending_index_work(&self) -> Result<Vec<IndexWork>> {
        let mut stmt = self.conn.prepare(
            "SELECT f.id, f.agent, f.role, f.version, p.version, p.next_seq, p.session_id, f.path, f.record_count
             FROM source_file f LEFT JOIN idx.file_progress p ON p.file_id = f.id
             WHERE f.excluded_by IS NULL
               AND (p.file_id IS NULL OR p.version != f.version OR p.next_seq < f.record_count)
             ORDER BY max(p.last_record_at) OVER (PARTITION BY f.agent, p.session_id,
                 CASE WHEN p.session_id IS NULL THEN f.id END) DESC NULLS LAST, f.id",
        )?;
        let rows = stmt.query_map([], |row| {
            let role: String = row.get(2)?;
            let version: i64 = row.get(3)?;
            let indexed: Option<i64> = row.get(4)?;
            let next: Option<i64> = row.get(5)?;
            let records: i64 = row.get(8)?;
            Ok((row.get(0)?, row.get(1)?, role, version, indexed, next, row.get(6)?, row.get(7)?, records))
        })?;
        let mut work = Vec::new();
        for row in rows {
            let (file_id, agent, role, version, indexed, next, session_id, path, records) = row?;
            let reset = indexed.is_some_and(|v: i64| v != version);
            let reparse = indexed == Some(-1);
            let from_seq = if reset { 0 } else { u64::try_from(next.unwrap_or(0)).map_err(corrupt)? };
            work.push(IndexWork {
                file_id,
                agent,
                path,
                role: role_from(&role),
                version,
                from_seq,
                record_count: u64::try_from(records).map_err(corrupt)?,
                reset,
                reparse,
                session_id: if reset { None } else { session_id },
            });
        }
        Ok(work)
    }

    /// Whether a file of the conversation waits to be parsed again. Its later files wait for it, so
    /// that the conversation's files are indexed in the order the archive took them.
    pub fn reparse_pending(&self, agent: &str, session_id: &str) -> Result<bool> {
        Ok(self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM idx.file_progress p JOIN source_file f ON f.id = p.file_id
               WHERE p.session_id = ?2 AND f.agent = ?1 AND p.version = -1 AND f.excluded_by IS NULL)",
            params![agent, session_id],
            |row| row.get(0),
        )?)
    }

    /// The sessions `scope` covers, including hidden attached chats so project edits apply before
    /// their first message makes them visible.
    pub fn sessions_to_group(&self, scope: GroupScope) -> Result<Vec<GroupingSession>> {
        let mut stmt = self.conn.prepare(
            "SELECT agent, session_id, cwd, project_id, repository_url, forked_from FROM idx.session
             WHERE ?1 OR project_id IS NULL OR ?2 AND cwd IN
               (SELECT cwd FROM observation WHERE status != 'resolved' OR json_extract(data, '$.needs_recheck') = 1
                UNION SELECT cwd FROM pending_observation_grouping)",
        )?;
        let all = scope == GroupScope::All;
        let unresolved = scope == GroupScope::NewAndUnresolved;
        let rows = stmt.query_map([all, unresolved], |row| {
            Ok(GroupingSession {
                agent: row.get(0)?,
                session_id: row.get(1)?,
                cwd: row.get(2)?,
                previous_project: row.get(3)?,
                repository_url: row.get(4)?,
                forked_from: row.get(5)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

impl Writer {
    /// Puts (agent, session id) pairs into projects in one transaction, so lists see a whole
    /// regrouping or none of it; rows already right are not written.
    pub fn set_projects(&mut self, assignments: &[(String, String, ProjectAssignment)]) -> Result<()> {
        let tx = self.conn_mut().transaction()?;
        {
            let mut update = tx.prepare(
                "UPDATE idx.session SET project_id = ?3
                 WHERE agent = ?1 AND session_id = ?2 AND project_id IS NOT ?3",
            )?;
            for (agent, session_id, assignment) in assignments {
                let project_id = match assignment {
                    ProjectAssignment::Project { root } => root.as_str(),
                    ProjectAssignment::Unclassified => "",
                    ProjectAssignment::Pending => catch_domain::PENDING_PROJECT_ID,
                };
                update.execute(params![agent, session_id, project_id])?;
            }
        }
        tx.commit()?;
        Ok(())
    }
}

struct Row<'a> {
    tx: &'a Transaction<'a>,
    work: &'a IndexWork,
    session_id: &'a str,
    seq: i64,
    sidechain: bool,
}

impl Row<'_> {
    /// The working directory and branch are the session's first; the version is its latest. A
    /// session grouped before its working directory was known is grouped again once it is.
    fn session_facts(&self, record: &ParsedRecord) -> Result<()> {
        if record.requires_message {
            self.tx.execute(
                "INSERT OR IGNORE INTO idx.session_content_requirement (file_id, agent, session_id)
                 VALUES (?1, ?2, ?3)",
                params![self.work.file_id, self.work.agent, self.session_id],
            )?;
        }
        self.tx.execute(
            "UPDATE idx.session SET cwd = coalesce(cwd, ?3), git_branch = coalesce(git_branch, ?4),
               agent_version = coalesce(?5, agent_version),
               repository_url = coalesce(repository_url, ?6), forked_from = coalesce(forked_from, ?7),
               project_id = CASE WHEN cwd IS NULL AND ?3 IS NOT NULL THEN NULL ELSE project_id END
             WHERE agent = ?1 AND session_id = ?2",
            params![
                self.work.agent,
                self.session_id,
                record.cwd,
                record.git_branch,
                record.agent_version,
                record.repository_url,
                record.forked_from
            ],
        )?;
        Ok(())
    }

    fn event(&self, event: &Event, record: &ParsedRecord) -> Result<()> {
        let at = record.at;
        let Self { tx, work, session_id, seq, sidechain } = self;
        match event {
            Event::Relay { agent, session_id: source_id } if !sidechain => {
                tx.execute(
                    "INSERT INTO idx.relay (file_id, seq, agent, session_id, source_agent, source_session_id)
                     SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE NOT EXISTS
                       (SELECT 1 FROM idx.message WHERE agent = ?3 AND session_id = ?4 AND sender = 'user' AND sidechain = 0)",
                    params![work.file_id, seq, work.agent, session_id, agent, source_id],
                )?;
            }
            Event::SessionTitle { text, manual } if !sidechain => {
                tx.execute(
                    "INSERT INTO idx.session_title (file_id, seq, agent, session_id, manual, text)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![work.file_id, seq, work.agent, session_id, manual, text],
                )?;
            }
            Event::Prompt { text } | Event::Reply { text } => {
                let sender = if matches!(event, Event::Prompt { .. }) { "user" } else { "agent" };
                let stage = match (event, record.reply_stage) {
                    (Event::Reply { .. }, Some(catch_domain::ChatReplyStage::Interim)) => Some("interim"),
                    (Event::Reply { .. }, Some(catch_domain::ChatReplyStage::Final)) => Some("final"),
                    _ => None,
                };
                tx.execute(
                    "INSERT INTO idx.message (file_id, seq, agent, session_id, sidechain, sender, at, text, reply_stage)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                    params![work.file_id, seq, work.agent, session_id, sidechain, sender, at, text, stage],
                )?;
                if !sidechain || sender == "user" {
                    let (id, pairs, chars) =
                        (tx.last_insert_rowid(), fts::pairs_text(text).text, fts::chars_text(text).text);
                    if !sidechain {
                        tx.execute(
                            "INSERT INTO idx.message_fts (rowid, pairs, chars) VALUES (?1, ?2, ?3)",
                            params![id, pairs, chars],
                        )?;
                    }
                    if sender == "user" {
                        let fts = if *sidechain { "child_prompt_fts" } else { "prompt_fts" };
                        tx.execute(
                            &format!("INSERT INTO idx.{fts} (rowid, pairs, chars) VALUES (?1, ?2, ?3)"),
                            params![id, pairs, chars],
                        )?;
                    }
                }
            }
            Event::ImagePrompt if !sidechain => {
                tx.execute(
                    "INSERT INTO idx.image_prompt (file_id, seq, agent, session_id, at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![work.file_id, seq, work.agent, session_id, at],
                )?;
            }
            Event::ToolCall { name, target, writes } => {
                tx.execute(
                    "INSERT INTO idx.tool_call (file_id, seq, agent, session_id, sidechain, at, name, target, writes)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                    params![work.file_id, seq, work.agent, session_id, sidechain, at, name, target, writes],
                )?;
            }
            Event::FileWritten { path, action } => {
                let action = match action {
                    WriteAction::Created => "created",
                    WriteAction::Modified => "modified",
                };
                tx.execute(
                    "INSERT INTO idx.file_write (file_id, seq, agent, session_id, at, path, action)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![work.file_id, seq, work.agent, session_id, at, path, action],
                )?;
            }
            Event::FileMoved { from, to } => {
                tx.execute(
                    "INSERT INTO idx.file_move (file_id, seq, agent, session_id, at, from_path, to_path)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![work.file_id, seq, work.agent, session_id, at, from, to],
                )?;
            }
            Event::Unknown { record_type, metadata } => {
                tx.execute(
                    "INSERT INTO idx.unknown_record (file_id, seq, record_type, metadata) VALUES (?1, ?2, ?3, ?4)",
                    params![work.file_id, seq, record_type, metadata],
                )?;
            }
            // Kept apart from messages so it never becomes a prompt, a title or a search match.
            Event::Context { text, origin } if !sidechain => {
                tx.execute(
                    "INSERT INTO idx.carried_context (file_id, seq, agent, session_id, origin, text)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![work.file_id, seq, work.agent, session_id, origin.as_str(), text],
                )?;
            }
            Event::Relay { .. }
            | Event::Context { .. }
            | Event::SessionTitle { .. }
            | Event::ImagePrompt
            | Event::Interrupted => {}
        }
        Ok(())
    }
}

/// A conversation is archived when the agent keeps every main file of it with the archived ones:
/// a copy the agent still keeps with current conversations leaves it current. The archive says
/// where each file is, so a rebuilt index finds the same.
pub(crate) fn refresh_archived(tx: &Transaction<'_>, agent: &str, session_id: &str) -> Result<()> {
    tx.execute(
        "UPDATE idx.session SET archived = coalesce((
           SELECT min(f.archived) FROM idx.file_progress p JOIN source_file f ON f.id = p.file_id
           WHERE p.session_id = ?2 AND f.agent = ?1 AND f.role = 'main'), 0)
         WHERE agent = ?1 AND session_id = ?2",
        params![agent, session_id],
    )?;
    Ok(())
}

/// Recomputes what lists show for a session from its main-file messages: the first prompt, the
/// last message and its sender, the number of prompts, and the time span.
fn refresh_session(tx: &Transaction<'_>, agent: &str, session_id: &str) -> Result<()> {
    let main = "FROM idx.message WHERE agent = ?1 AND session_id = ?2 AND sidechain = 0";
    let first_prompt: Option<String> = tx
        .query_row(
            &format!("SELECT text {main} AND sender = 'user' ORDER BY file_id, seq, id LIMIT 1"),
            params![agent, session_id],
            |row| row.get(0),
        )
        .optional()?;
    let last: Option<(String, String)> = tx
        .query_row(
            &format!("SELECT text, sender {main} ORDER BY file_id DESC, seq DESC, id DESC LIMIT 1"),
            params![agent, session_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    tx.execute(
        &format!(
            "UPDATE idx.session SET first_prompt = ?3, last_message = ?4, last_sender = ?5,
               source_title = coalesce(
                 (SELECT text FROM source_session_title WHERE agent = ?1 AND session_id = ?2),
                 (SELECT text FROM idx.session_title WHERE agent = ?1 AND session_id = ?2
                   ORDER BY manual DESC, file_id DESC, seq DESC LIMIT 1)),
               turn_count = (SELECT count(*) {main} AND sender = 'user')
                 + (SELECT count(*) FROM idx.image_prompt WHERE agent = ?1 AND session_id = ?2),
               started_at = (SELECT min(at) FROM (SELECT at {main} UNION ALL
                 SELECT at FROM idx.image_prompt WHERE agent = ?1 AND session_id = ?2 UNION ALL
                 SELECT at FROM idx.tool_call WHERE agent = ?1 AND session_id = ?2 AND sidechain = 0)),
               updated_at = (SELECT max(at) FROM (SELECT at {main} UNION ALL
                 SELECT at FROM idx.image_prompt WHERE agent = ?1 AND session_id = ?2 UNION ALL
                 SELECT at FROM idx.tool_call WHERE agent = ?1 AND session_id = ?2 AND sidechain = 0))
             WHERE agent = ?1 AND session_id = ?2"
        ),
        params![agent, session_id, first_prompt, last.as_ref().map(|l| &l.0), last.as_ref().map(|l| &l.1)],
    )?;
    Ok(())
}

/// A conversation whose file started over without its records: one with other files left is
/// summed up again from them, archived or not by them, and one with none left is no longer shown.
fn forget_session_rows(tx: &Transaction<'_>, agent: &str, session_id: &str) -> Result<()> {
    let others: bool = tx.query_row(
        "SELECT EXISTS (SELECT 1 FROM idx.file_progress p JOIN source_file f ON f.id = p.file_id
           WHERE f.agent = ?1 AND p.session_id = ?2)",
        params![agent, session_id],
        |row| row.get(0),
    )?;
    if others {
        refresh_session(tx, agent, session_id)?;
        return refresh_archived(tx, agent, session_id);
    }
    tx.execute("DELETE FROM idx.session WHERE agent = ?1 AND session_id = ?2", params![agent, session_id])?;
    Ok(())
}

/// Removes what an earlier version of a file indexed, before that file is indexed from its start.
/// Returns the conversation those rows belonged to.
fn forget_indexed(tx: &Transaction<'_>, file_id: i64) -> Result<Option<String>> {
    let session: Option<String> = tx
        .query_row("SELECT session_id FROM idx.file_progress WHERE file_id = ?1", [file_id], |row| row.get(0))
        .optional()?
        .flatten();
    for table in [
        "message",
        "image_prompt",
        "input_provenance",
        "prompt_choice_alias",
        "tool_call",
        "file_write",
        "file_move",
        "unknown_record",
        "relay",
        "carried_context",
        "session_title",
        "session_content_requirement",
    ] {
        if table == "message" {
            for fts in ["prompt_fts", "child_prompt_fts", "message_fts"] {
                tx.execute(
                    &format!(
                        "DELETE FROM idx.{fts} WHERE rowid IN (SELECT id FROM idx.message WHERE file_id = ?1)"
                    ),
                    [file_id],
                )?;
            }
        }
        tx.execute(&format!("DELETE FROM idx.{table} WHERE file_id = ?1"), [file_id])?;
    }
    Ok(session)
}
