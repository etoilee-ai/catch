//! Shared project names, membership and activity order for navigation and the library.
use crate::{Reader, Result, query::project_name};
use catch_domain::{AgentId, LibraryProject, LibraryProjectState, ProjectSummary};

impl Reader {
    /// Projects with at least one conversation that the user did not hide or archive, most
    /// recently active first, with the user's edits; counts and activity leave archived
    /// conversations out. Unclassified sessions form the entry with an empty id.
    pub fn projects(&self) -> Result<Vec<ProjectSummary>> {
        self.project_summaries(false, false)
    }

    /// The projects the user hid, which the project list leaves out, so they can be shown again:
    /// each with every conversation it holds, archived ones too, so one whose conversations are all
    /// archived can still be shown again.
    pub fn hidden_projects(&self) -> Result<Vec<ProjectSummary>> {
        self.project_summaries(true, false)
    }

    /// Navigation metadata from one read snapshot: concurrent edits cannot duplicate a project
    /// across current, hidden and archived groups or leave it between groups.
    pub fn library_projects(&self) -> Result<Vec<LibraryProject>> {
        let transaction = self.conn.unchecked_transaction()?;
        let mut projects = Vec::new();
        for (summaries, state) in [
            (self.projects()?, LibraryProjectState::Current),
            (self.hidden_projects()?, LibraryProjectState::Hidden),
            (self.project_summaries(false, true)?, LibraryProjectState::Archived),
        ] {
            projects.extend(
                summaries.into_iter().map(|summary| LibraryProject { summary, state: state.clone() }),
            );
        }
        transaction.commit()?;
        Ok(projects)
    }

    fn project_summaries(&self, hidden: bool, archived_only: bool) -> Result<Vec<ProjectSummary>> {
        let mut stmt = self.conn.prepare(
            "SELECT s.project_id, count(*), group_concat(DISTINCT s.agent), max(s.updated_at),
               e.name, e.color, e.purpose
             FROM idx.visible_session s LEFT JOIN settings.project_edit e ON e.project_id = s.project_id
             WHERE s.project_id IS NOT NULL AND coalesce(e.hidden, 0) = ?1 AND (?1 OR ?2 OR NOT s.archived)
             GROUP BY s.project_id HAVING NOT ?2 OR sum(NOT s.archived) = 0
             ORDER BY max(s.updated_at) DESC NULLS LAST, s.project_id",
        )?;
        let rows = stmt.query_map([hidden, archived_only], |row| {
            let id: String = row.get(0)?;
            let agents: String = row.get(2)?;
            let mut agents: Vec<AgentId> = agents.split(',').map(|a| AgentId(a.to_owned())).collect();
            agents.sort();
            let name: Option<String> = row.get(4)?;
            Ok(ProjectSummary {
                name: name.unwrap_or_else(|| project_name(&id)),
                color: row.get(5)?,
                purpose: row.get(6)?,
                id,
                session_count: row.get(1)?,
                agents,
                last_activity: row.get(3)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}
