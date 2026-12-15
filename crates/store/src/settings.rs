//! What the user decided (ADR-0001 §3): excluded directories and project edits. `settings.db` is
//! never rebuilt; grouping applies the overrides again whenever it runs.

use std::collections::BTreeMap;

use catch_domain::{MergedProject, Millis, ProjectChanges, ProjectEdit, ProjectOverrides, SessionSummary};
use rusqlite::{OptionalExtension, params};

use crate::query::{SESSION_COLUMNS, project_name, session};
use crate::{Reader, Result, Writer};

/// Recorded with every change to merges or hand placements, in the same transaction.
const REGROUP: &str = "INSERT OR IGNORE INTO settings.pending_regroup (id) VALUES (1)";

impl Reader {
    pub fn source_directories(&self) -> Result<BTreeMap<String, String>> {
        let mut stmt = self.conn.prepare("SELECT agent, path FROM settings.source_directory")?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn excluded_dirs(&self) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare("SELECT path FROM settings.excluded_dir ORDER BY path")?;
        let rows = stmt.query_map([], |row| row.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The user left the first-run screen for the app; until then Catch opens on that screen. A
    /// read before the writer settled an upgraded workspace answers as the writer will settle it.
    pub fn first_run_done(&self) -> Result<bool> {
        Ok(self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM settings.first_run)
                 OR (EXISTS (SELECT 1 FROM settings.first_run_undecided) AND EXISTS (SELECT 1 FROM idx.session))",
            [],
            |row| row.get(0),
        )?)
    }

    /// The user chose to let Catch into the protected folder `dir`, so macOS asked them (ADR-0011).
    pub fn folder_requested(&self, dir: &str) -> Result<bool> {
        Ok(self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM settings.folder_access WHERE path = ?1)",
            [dir],
            |row| row.get(0),
        )?)
    }

    /// A change to merges or hand placements is not applied to every conversation yet.
    pub fn regroup_pending(&self) -> Result<bool> {
        Ok(self.conn.query_row("SELECT count(*) > 0 FROM settings.pending_regroup", [], |row| row.get(0))?)
    }

    /// What the user set for `project_id`; nothing set reads as the default.
    pub fn project_edit(&self, project_id: &str) -> Result<ProjectEdit> {
        let edit = self
            .conn
            .query_row(
                "SELECT name, color, purpose, hidden FROM settings.project_edit WHERE project_id = ?1",
                [project_id],
                |row| {
                    Ok(ProjectEdit {
                        name: row.get(0)?,
                        color: row.get(1)?,
                        purpose: row.get(2)?,
                        hidden: row.get(3)?,
                    })
                },
            )
            .optional()?;
        Ok(edit.unwrap_or_default())
    }

    /// For every project the user merged others into or put conversations into by hand: what was
    /// merged into it, by the names the user knows, and how many conversations it holds by hand.
    /// Settings lists every project's undo at once, so this is one read for all of them.
    pub fn project_changes(&self) -> Result<Vec<ProjectChanges>> {
        fn of(changes: &mut BTreeMap<String, ProjectChanges>, project_id: String) -> &mut ProjectChanges {
            changes.entry(project_id.clone()).or_insert_with(|| ProjectChanges {
                project_id,
                merged: Vec::new(),
                placed_by_hand: 0,
            })
        }
        let mut changes = BTreeMap::new();
        let mut stmt = self.conn.prepare(
            "SELECT m.into_id, m.project_id, e.name FROM settings.project_merge m
             LEFT JOIN settings.project_edit e ON e.project_id = m.project_id
             ORDER BY m.into_id, m.project_id",
        )?;
        let merges = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, Option<String>>(2)?))
        })?;
        for merge in merges {
            let (into, id, name) = merge?;
            of(&mut changes, into)
                .merged
                .push(MergedProject { name: name.unwrap_or_else(|| project_name(&id)), id });
        }
        let mut stmt = self.conn.prepare(
            "SELECT coalesce(s.project_id, ''), count(*) FROM idx.visible_session s
             JOIN settings.session_project p ON p.agent = s.agent AND p.session_id = s.session_id
             GROUP BY 1",
        )?;
        for placed in stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, u32>(1)?)))? {
            let (project_id, count) = placed?;
            of(&mut changes, project_id).placed_by_hand = count;
        }
        Ok(changes.into_values().collect())
    }

    /// The conversations in `project_id` that are there because the user put them there by hand,
    /// most recently active first; archived ones too, so one listed with the archived ones can
    /// still be moved back.
    pub fn placed_by_hand(&self, project_id: &str) -> Result<Vec<SessionSummary>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {SESSION_COLUMNS} FROM idx.visible_session s
             WHERE coalesce(s.project_id, '') = ?1
               AND EXISTS (SELECT 1 FROM settings.session_project p
                           WHERE p.agent = s.agent AND p.session_id = s.session_id)
             ORDER BY s.updated_at DESC NULLS LAST, s.session_id"
        ))?;
        let rows = stmt.query_map([project_id], session)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn project_overrides(&self) -> Result<ProjectOverrides> {
        let mut overrides = ProjectOverrides::default();
        let mut stmt =
            self.conn.prepare("SELECT agent, session_id, project_id FROM settings.session_project")?;
        for row in stmt.query_map([], |row| Ok(((row.get(0)?, row.get(1)?), row.get(2)?)))? {
            let (key, project) = row?;
            overrides.assigned.insert(key, project);
        }
        let mut stmt = self.conn.prepare("SELECT project_id, into_id FROM settings.project_merge")?;
        for row in stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))? {
            let (project, into) = row?;
            overrides.merged.insert(project, into);
        }
        let mut stmt = self.conn.prepare("SELECT project_id FROM settings.project_edit WHERE hidden")?;
        overrides.hidden = stmt.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?;
        Ok(overrides)
    }
}

impl Writer {
    pub fn set_source_directory(&mut self, agent: &str, path: Option<&str>) -> Result<()> {
        if let Some(path) = path {
            self.conn().execute(
                "INSERT INTO settings.source_directory (agent, path) VALUES (?1, ?2)
                 ON CONFLICT(agent) DO UPDATE SET path = excluded.path",
                params![agent, path],
            )?;
        } else {
            self.conn().execute("DELETE FROM settings.source_directory WHERE agent = ?1", [agent])?;
        }
        Ok(())
    }

    pub fn exclude_dir(&mut self, dir: &str, at: Millis) -> Result<()> {
        self.discard_backups_and_damaged()?;
        self.conn().execute(
            "INSERT INTO settings.excluded_dir (path, added_at) VALUES (?1, ?2) ON CONFLICT DO NOTHING",
            params![dir, at],
        )?;
        Ok(())
    }

    /// Takes `dir` off the list and forgets the files skipped because of it, so the next sync
    /// reads them again from their start.
    pub fn include_dir(&mut self, dir: &str) -> Result<()> {
        self.discard_backups()?;
        let tx = self.conn_mut().transaction()?;
        tx.execute("DELETE FROM settings.excluded_dir WHERE path = ?1", [dir])?;
        tx.execute("DELETE FROM source_file WHERE excluded_by = ?1", [dir])?;
        tx.execute("DELETE FROM excluded_session WHERE excluded_by = ?1", [dir])?;
        tx.commit()?;
        Ok(())
    }

    /// Records that the user entered Catch from the first-run screen, at the first time they did.
    /// Decides, once, whether a workspace that existed before the first-run flag is past the
    /// first-run screen: one that holds conversations is one its user has been using. Writer::open
    /// runs this before any sync, so a new workspace is still empty here, even when its first sync
    /// was interrupted; the decision and its marker go in one transaction, so a crash repeats it.
    pub(crate) fn settle_first_run(&mut self) -> Result<()> {
        let tx = self.conn_mut().transaction()?;
        tx.execute(
            "INSERT INTO settings.first_run (id, entered_at)
             SELECT 1, unixepoch() * 1000
             WHERE EXISTS (SELECT 1 FROM settings.first_run_undecided) AND EXISTS (SELECT 1 FROM idx.session)
             ON CONFLICT DO NOTHING",
            [],
        )?;
        tx.execute("DELETE FROM settings.first_run_undecided", [])?;
        tx.commit()?;
        Ok(())
    }

    /// Records that the user let Catch into the protected folder `dir`, at the first time they did.
    pub fn request_folder(&mut self, dir: &str, at: Millis) -> Result<()> {
        self.conn().execute(
            "INSERT INTO settings.folder_access (path, requested_at) VALUES (?1, ?2) ON CONFLICT DO NOTHING",
            params![dir, at],
        )?;
        Ok(())
    }

    pub fn finish_first_run(&mut self, at: Millis) -> Result<()> {
        self.conn().execute(
            "INSERT INTO settings.first_run (id, entered_at) VALUES (1, ?1) ON CONFLICT DO NOTHING",
            [at],
        )?;
        Ok(())
    }

    pub fn edit_project(&mut self, project_id: &str, edit: &ProjectEdit) -> Result<()> {
        self.conn().execute(
            "INSERT INTO settings.project_edit (project_id, name, color, purpose, hidden)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT (project_id) DO UPDATE SET name = ?2, color = ?3, purpose = ?4, hidden = ?5",
            params![project_id, edit.name, edit.color, edit.purpose, edit.hidden],
        )?;
        Ok(())
    }

    /// Shows `project_id` as part of `into`, which the caller made sure is not merged itself;
    /// projects merged into `project_id` move to `into` as well, so no merge points at a merge.
    pub fn merge_project(&mut self, project_id: &str, into: &str) -> Result<()> {
        let tx = self.conn_mut().transaction()?;
        tx.execute(
            "INSERT INTO settings.project_merge (project_id, into_id) VALUES (?1, ?2)
             ON CONFLICT (project_id) DO UPDATE SET into_id = ?2",
            params![project_id, into],
        )?;
        tx.execute(
            "UPDATE settings.project_merge SET into_id = ?2 WHERE into_id = ?1",
            params![project_id, into],
        )?;
        tx.execute(REGROUP, [])?;
        tx.commit()?;
        Ok(())
    }

    pub fn unmerge_project(&mut self, project_id: &str) -> Result<()> {
        let tx = self.conn_mut().transaction()?;
        tx.execute("DELETE FROM settings.project_merge WHERE project_id = ?1", [project_id])?;
        tx.execute(REGROUP, [])?;
        tx.commit()?;
        Ok(())
    }

    /// Puts a conversation into `project_id` by hand, or back where grouping puts it for `None`.
    pub fn assign_session(&mut self, agent: &str, session_id: &str, project_id: Option<&str>) -> Result<()> {
        let tx = self.conn_mut().transaction()?;
        match project_id {
            Some(project_id) => tx.execute(
                "INSERT INTO settings.session_project (agent, session_id, project_id) VALUES (?1, ?2, ?3)
                 ON CONFLICT (agent, session_id) DO UPDATE SET project_id = ?3",
                params![agent, session_id, project_id],
            )?,
            None => tx.execute(
                "DELETE FROM settings.session_project WHERE agent = ?1 AND session_id = ?2",
                params![agent, session_id],
            )?,
        };
        tx.execute(REGROUP, [])?;
        tx.commit()?;
        Ok(())
    }

    /// Carries what the user decided about project `from` over to `to`, which its conversations
    /// group into now that Catch can read where they ran (ADR-0011): its name, colour, purpose and
    /// hiding, a merge, the projects merged into it and the conversations put there by hand. What
    /// was decided about `to` itself wins, and no merge ends up pointing at a merged project.
    pub fn move_project_decisions(&mut self, from: &str, to: &str) -> Result<()> {
        let tx = self.conn_mut().transaction()?;
        let before = tx.total_changes();
        tx.execute(
            "INSERT INTO settings.project_edit (project_id, name, color, purpose, hidden)
             SELECT ?2, name, color, purpose, hidden FROM settings.project_edit WHERE project_id = ?1
             ON CONFLICT (project_id) DO NOTHING",
            params![from, to],
        )?;
        tx.execute("DELETE FROM settings.project_edit WHERE project_id = ?1", [from])?;
        tx.execute(
            "INSERT INTO settings.project_merge (project_id, into_id)
             SELECT ?2, into_id FROM settings.project_merge WHERE project_id = ?1 AND into_id != ?2
             ON CONFLICT (project_id) DO NOTHING",
            params![from, to],
        )?;
        tx.execute(
            "DELETE FROM settings.project_merge WHERE project_id = ?1 OR (project_id = ?2 AND into_id = ?1)",
            params![from, to],
        )?;
        tx.execute(
            "UPDATE settings.project_merge
             SET into_id = coalesce((SELECT into_id FROM settings.project_merge WHERE project_id = ?2), ?2)
             WHERE into_id = ?1",
            params![from, to],
        )?;
        tx.execute(
            "UPDATE settings.session_project SET project_id = ?2 WHERE project_id = ?1",
            params![from, to],
        )?;
        if tx.total_changes() != before {
            tx.execute(REGROUP, [])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Every conversation was grouped again after the last change to merges or placements.
    pub fn regrouped(&mut self) -> Result<()> {
        self.conn().execute("DELETE FROM settings.pending_regroup", [])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_agent_location_survives_reopening_and_can_be_reset() {
        let dir = tempfile::tempdir().unwrap();
        {
            let mut writer = Writer::open(dir.path()).unwrap();
            writer.set_source_directory("codex", Some("/old")).unwrap();
            writer.set_source_directory("claude-code", Some("/claude")).unwrap();
            writer.set_source_directory("codex", Some("/work/codex")).unwrap();
        }
        let mut writer = Writer::open(dir.path()).unwrap();
        assert_eq!(writer.reader().source_directories().unwrap()["codex"], "/work/codex");
        writer.set_source_directory("codex", None).unwrap();
        assert_eq!(
            writer.reader().source_directories().unwrap(),
            [("claude-code".into(), "/claude".into())].into()
        );
    }

    #[test]
    fn the_first_run_is_done_once_the_user_entered() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        assert!(!writer.reader().first_run_done().unwrap());
        writer.finish_first_run(5).unwrap();
        writer.finish_first_run(9).unwrap();
        assert!(writer.reader().first_run_done().unwrap());
    }

    #[test]
    fn a_workspace_with_conversations_from_before_the_first_run_screen_skips_it() {
        use catch_domain::{Event, FileRole};

        use crate::query::tests::{index, record};

        const MIGRATION: &str = "20261122150000_first_run";

        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        index(&mut writer, "/s1.jsonl", FileRole::Main, &[record(1, Event::Prompt { text: "hi".into() })]);
        drop(writer);
        // Opened again while its first sync has written conversations: still a new workspace.
        let writer = Writer::open(dir.path()).unwrap();
        assert!(!writer.reader().first_run_done().unwrap());
        drop(writer);

        // The same workspace as a Catch without the first-run flag left it, then upgraded as far as
        // the migration before stopping, as a crash would leave it.
        let settings = rusqlite::Connection::open(dir.path().join("settings.db")).unwrap();
        settings
            .execute_batch(&format!(
                "DROP TABLE first_run; DROP TABLE first_run_undecided;
                 DELETE FROM schema_migration WHERE id = '{MIGRATION}';
                 {}
                 INSERT INTO schema_migration (id, applied_at) VALUES ('{MIGRATION}', 0);",
                include_str!("../migrations/settings/20261122150000_first_run.sql")
            ))
            .unwrap();
        drop(settings);
        let writer = Writer::open(dir.path()).unwrap();
        assert!(writer.reader().first_run_done().unwrap());
    }

    #[test]
    fn a_read_before_the_writer_settles_the_first_run_answers_as_it_will() {
        use catch_domain::{Event, FileRole};

        use crate::Reader;
        use crate::query::tests::{index, record};

        let dir = tempfile::tempdir().unwrap();
        let undecided = || {
            let settings = rusqlite::Connection::open(dir.path().join("settings.db")).unwrap();
            settings.execute("INSERT INTO first_run_undecided (id) VALUES (1)", []).unwrap();
        };
        drop(Writer::open(dir.path()).unwrap());
        undecided();
        assert!(!Reader::open(dir.path()).unwrap().first_run_done().unwrap());

        let mut writer = Writer::open(dir.path()).unwrap();
        index(&mut writer, "/s1.jsonl", FileRole::Main, &[record(1, Event::Prompt { text: "hi".into() })]);
        drop(writer);
        undecided();
        assert!(Reader::open(dir.path()).unwrap().first_run_done().unwrap());
    }

    #[test]
    fn merges_never_point_at_a_merged_project() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        writer.merge_project("/w/a", "/w/b").unwrap();
        writer.merge_project("/w/b", "/w/c").unwrap();
        writer.assign_session("claude-code", "s1", Some("/w/a")).unwrap();
        assert!(writer.reader().regroup_pending().unwrap());
        writer.regrouped().unwrap();
        assert!(!writer.reader().regroup_pending().unwrap());
        let overrides = writer.reader().project_overrides().unwrap();
        assert_eq!(overrides.merged.get("/w/a").map(String::as_str), Some("/w/c"));
        assert_eq!(overrides.merged.get("/w/b").map(String::as_str), Some("/w/c"));
        assert_eq!(overrides.assigned.len(), 1);

        writer.unmerge_project("/w/a").unwrap();
        writer.assign_session("claude-code", "s1", None).unwrap();
        let overrides = writer.reader().project_overrides().unwrap();
        assert_eq!(overrides.merged.keys().collect::<Vec<_>>(), ["/w/b"]);
        assert!(overrides.assigned.is_empty());
    }

    #[test]
    fn decisions_move_to_the_project_a_directory_turned_out_to_be_in_and_its_own_win() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let named = |name: &str| ProjectEdit { name: Some(name.into()), ..Default::default() };
        writer.edit_project("/d/shop/src", &named("Shop")).unwrap();
        writer.merge_project("/d/shop/src", "/w/store").unwrap();
        writer.merge_project("/d/notes", "/d/shop/src").unwrap();
        writer.assign_session("claude-code", "s1", Some("/d/shop/src")).unwrap();
        writer.edit_project("/d/site/docs", &named("Docs")).unwrap();
        writer.edit_project("/d/site", &named("Site")).unwrap();

        writer.move_project_decisions("/d/shop/src", "/d/shop").unwrap();
        writer.move_project_decisions("/d/site/docs", "/d/site").unwrap();
        let reader = writer.reader();
        assert_eq!(reader.project_edit("/d/shop").unwrap().name.as_deref(), Some("Shop"));
        assert_eq!(reader.project_edit("/d/shop/src").unwrap(), ProjectEdit::default());
        // The project's own name wins over the one its directory had.
        assert_eq!(reader.project_edit("/d/site").unwrap().name.as_deref(), Some("Site"));
        let overrides = reader.project_overrides().unwrap();
        assert_eq!(overrides.merged.get("/d/shop").map(String::as_str), Some("/w/store"));
        // Merged into the project that is itself merged: shown where that one is, not in a merge.
        assert_eq!(overrides.merged.get("/d/notes").map(String::as_str), Some("/w/store"));
        assert!(!overrides.merged.contains_key("/d/shop/src"));
        let placed = overrides.assigned.get(&("claude-code".into(), "s1".into()));
        assert_eq!(placed.map(String::as_str), Some("/d/shop"));
    }
}
