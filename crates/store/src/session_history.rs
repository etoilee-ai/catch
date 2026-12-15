//! File identities for ephemeral history reads. No second conversation store is introduced.

use catch_domain::{ContextOrigin, FileRole};
use rusqlite::{OptionalExtension, params};

use crate::{Reader, Result};

#[derive(Debug)]
pub struct SessionFile {
    pub id: i64,
    pub path: String,
    pub version: i64,
}

impl Reader {
    pub fn chat_relays(&self) -> Result<Vec<catch_domain::ChatRelay>> {
        let mut statement = self.conn.prepare(
            "SELECT r.agent, r.session_id, r.source_agent, r.source_session_id, s.project_id
             FROM idx.relay r LEFT JOIN idx.visible_session s ON s.agent = r.source_agent AND s.session_id = r.source_session_id
             WHERE (r.file_id, r.seq) IN (SELECT file_id, min(seq) FROM idx.relay GROUP BY agent, session_id)",
        )?;
        let rows = statement.query_map([], |row| {
            Ok(catch_domain::ChatRelay {
                agent: row.get(0)?,
                session_id: row.get(1)?,
                source_agent: row.get(2)?,
                source_session_id: row.get(3)?,
                source_project_id: row.get(4)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// What the conversation's main thread carried that the user did not write, in order: a
    /// relay's context, or the task another app started and every later turn it sent.
    pub fn carried_context(&self, agent: &str, session_id: &str) -> Result<Vec<(ContextOrigin, String)>> {
        let mut statement = self.conn.prepare(
            "SELECT origin, text FROM idx.carried_context WHERE agent = ?1 AND session_id = ?2
             ORDER BY file_id, seq",
        )?;
        let rows = statement.query_map(params![agent, session_id], |row| {
            let origin =
                if row.get::<_, String>(0)? == "task" { ContextOrigin::Task } else { ContextOrigin::Relay };
            Ok((origin, row.get(1)?))
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Only main-thread files currently indexed for this conversation, excluding purged content.
    pub fn session_files(&self, agent: &str, session_id: &str) -> Result<Vec<SessionFile>> {
        self.files_of_role(agent, session_id, FileRole::Main)
    }

    /// Current sidechain files already indexed under the parent; each adapter still verifies its identity.
    pub fn session_sidechains(&self, agent: &str, session_id: &str) -> Result<Vec<SessionFile>> {
        self.files_of_role(agent, session_id, FileRole::Sidechain)
    }

    fn files_of_role(&self, agent: &str, session_id: &str, role: FileRole) -> Result<Vec<SessionFile>> {
        let mut statement = self.conn.prepare(
            "SELECT f.id, f.path, f.version FROM source_file f
             JOIN idx.file_progress p ON p.file_id = f.id
             WHERE f.agent = ?1 AND p.session_id = ?2 AND f.role = ?3
               AND (?3 = 'main' OR p.version = f.version)
               AND f.excluded_by IS NULL ORDER BY f.id",
        )?;
        let rows = statement
            .query_map(params![agent, session_id, crate::archive::role_name(role)], |row| {
                Ok(SessionFile { id: row.get(0)?, path: row.get(1)?, version: row.get(2)? })
            })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn session_git_branch(&self, agent: &str, session_id: &str) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row(
                "SELECT git_branch FROM idx.visible_session WHERE agent = ?1 AND session_id = ?2",
                params![agent, session_id],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten()
            .filter(|branch| !branch.trim().is_empty()))
    }
}

#[cfg(test)]
mod tests {
    use catch_domain::{Event, FileRole, ParsedRecord, ProjectAssignment};

    use crate::query::tests::{index, record};

    #[test]
    fn relay_links_get_the_sources_own_project_when_it_is_indexed() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = crate::Writer::open(dir.path()).unwrap();
        let source = ParsedRecord {
            session_id: Some("origin".into()),
            ..record(1, Event::Prompt { text: "Original request".into() })
        };
        let relay = Event::Relay { agent: "claude-code".into(), session_id: "origin".into() };
        index(&mut writer, "/s1.jsonl", FileRole::Main, &[record(2, relay)]);
        assert!(writer.reader().chat_relays().unwrap()[0].source_project_id.is_none());
        index(&mut writer, "/origin.jsonl", FileRole::Main, &[source]);
        writer
            .set_projects(&[(
                "claude-code".into(),
                "origin".into(),
                ProjectAssignment::Project { root: "recorded-project".into() },
            )])
            .unwrap();
        assert_eq!(
            writer.reader().chat_relays().unwrap()[0].source_project_id.as_deref(),
            Some("recorded-project")
        );
    }
}
