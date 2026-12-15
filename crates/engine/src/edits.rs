//! The user's decisions (PRD FR-20, NFR-09): excluded directories and project edits. Each one is
//! written to `settings.db`, which outlives the index, and then applied to what lists show.

use std::collections::HashMap;
use std::path::Path;

use catch_domain::{Excluded, ProjectChange, ProjectEdit};
use catch_source::SourceAdapter;
use catch_store::{GroupScope, Reader, dir_key};

use crate::{Edit, EngineError, health, now};

/// How many conversations [`Edit::exclude_dir`] would delete for `dir` now. It needs only a
/// reader, so the user can be told before deciding.
pub fn conversations_under(reader: &Reader, dir: &Path) -> catch_store::Result<usize> {
    reader.conversations_under(&dir_key(&dir.to_string_lossy()))
}

impl Edit<'_> {
    /// Saves the source location after checking it with the adapter configured for that location.
    pub fn set_source_directory(
        &mut self,
        agent: &str,
        directory: Option<&str>,
        adapter: &SourceAdapter,
    ) -> Result<(), EngineError> {
        if let Some(directory) = directory {
            if !Path::new(directory).is_absolute() {
                return Err(catch_domain::SourceDirectoryIssue::NotAbsolute.into());
            }
            health::validate_source_directory(adapter)?;
        }
        Ok(self.engine.store.set_source_directory(agent, directory)?)
    }

    /// Stops keeping the conversations that run in `dir` or below it and deletes what Catch
    /// holds of them. Returns the directory as stored and how many conversations were deleted.
    pub fn exclude_dir(&mut self, dir: &Path) -> Result<Excluded, EngineError> {
        let dir = dir_key(&dir.to_string_lossy());
        self.engine.store.exclude_dir(&dir, now())?;
        self.engine.markdown_current = false;
        // A paused pass found and reported files that are now excluded, and a pass begun afresh
        // finishes the purge below if it fails: from here on the next sync starts over.
        self.engine.paused = None;
        let purged = self.engine.store.purge_under(&dir)?;
        self.engine.remote_roots = None;
        // Also finishes the cleanup of an earlier purge a power loss cut short.
        self.engine.store.finish_purge()?;
        Ok(Excluded { dir, deleted: u32::try_from(purged).unwrap_or(u32::MAX) })
    }

    /// Keeps `dir`'s conversations again; the next sync reads their files anew.
    pub fn include_dir(&mut self, dir: &Path) -> Result<(), EngineError> {
        self.engine.store.include_dir(&dir_key(&dir.to_string_lossy()))?;
        // The sync that follows reads the directory's files anew, also those a paused pass passed.
        self.engine.paused = None;
        Ok(())
    }

    /// The user entered Catch from the first-run screen, so it opens on the home page from now on.
    pub fn finish_first_run(&mut self) -> Result<(), EngineError> {
        if !self.engine.reader().first_run_done()? {
            self.engine.markdown_current = false;
        }
        Ok(self.engine.store.finish_first_run(now())?)
    }

    pub(crate) fn edit_project(&mut self, project_id: &str, edit: &ProjectEdit) -> Result<(), EngineError> {
        if project_id.is_empty() {
            return Err(EngineError::NotAProject);
        }
        let previous = self.engine.reader().project_edit(project_id)?;
        self.engine.store.edit_project(project_id, edit)?;
        if previous.name != edit.name {
            self.engine.markdown_current = false;
        }
        if previous.hidden != edit.hidden {
            self.engine.group_projects(&mut HashMap::new(), GroupScope::All)?;
        }
        Ok(())
    }

    /// Makes `changes` to a project in one write, so a save is kept whole or not at all, and keeps
    /// the rest the user set. Text left blank puts back what Catch finds by itself: the
    /// directory's name, or the purpose it reads.
    pub fn change_project(
        &mut self,
        project_id: &str,
        changes: Vec<ProjectChange>,
    ) -> Result<(), EngineError> {
        let mut edit = self.engine.reader().project_edit(project_id)?;
        for change in changes {
            match change {
                ProjectChange::Name(name) => edit.name = written(name),
                ProjectChange::Color(color) => edit.color = color,
                ProjectChange::Purpose(purpose) => edit.purpose = written(purpose),
                ProjectChange::Hidden(hidden) => edit.hidden = hidden,
            }
        }
        self.edit_project(project_id, &edit)
    }

    /// Shows `project_id`'s conversations as part of `into` (or of the project `into` is part
    /// of).
    pub fn merge_project(&mut self, project_id: &str, into: &str) -> Result<(), EngineError> {
        if project_id.is_empty() || into.is_empty() {
            return Err(EngineError::NotAProject);
        }
        let merged = self.engine.reader().project_overrides()?.merged;
        let into = merged.get(into).map_or(into, String::as_str);
        if into == project_id {
            return Err(EngineError::MergeIntoItself);
        }
        self.engine.store.merge_project(project_id, into)?;
        self.engine.group_projects(&mut HashMap::new(), GroupScope::All)
    }

    pub fn unmerge_project(&mut self, project_id: &str) -> Result<(), EngineError> {
        self.engine.store.unmerge_project(project_id)?;
        self.engine.group_projects(&mut HashMap::new(), GroupScope::All)
    }

    /// Puts a conversation into `project_id` by hand, or back where grouping puts it for `None`.
    pub fn assign_session(
        &mut self,
        agent: &str,
        session_id: &str,
        project_id: Option<&str>,
    ) -> Result<(), EngineError> {
        if project_id == Some("") {
            return Err(EngineError::NotAProject);
        }
        self.engine.store.assign_session(agent, session_id, project_id)?;
        self.engine.group_projects(&mut HashMap::new(), GroupScope::All)
    }
}

/// Text the user wrote, without the blanks around it; nothing but blanks is no text.
fn written(text: Option<String>) -> Option<String> {
    text.map(|text| text.trim().to_owned()).filter(|text| !text.is_empty())
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use catch_domain::{Cursor, Event, FileRole, Fingerprint, MergedProject, ParsedRecord, ProjectChanges};
    use catch_store::FileKey;

    use super::*;
    use crate::Engine;
    use crate::test_support::{add, dir, engine, index};

    /// (id, name, session count) of each listed project.
    fn projects(engine: &Engine) -> Vec<(String, String, u32)> {
        let mut projects: Vec<_> = engine
            .reader()
            .projects()
            .unwrap()
            .into_iter()
            .map(|p| (p.id, p.name, p.session_count))
            .collect();
        projects.sort();
        projects
    }

    #[test]
    fn project_edits_win_over_grouping_and_outlive_the_index() {
        let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, b) = (dir(home.path(), "a"), dir(home.path(), "b"));
        let sessions = [("s1", a.as_path()), ("s2", b.as_path()), ("s3", home.path())];
        let mut engine = engine(data.path(), home.path());
        add(&mut engine.store, &sessions);
        engine.sync().unwrap();
        let (a_id, b_id) = (a.to_string_lossy().into_owned(), b.to_string_lossy().into_owned());
        assert_eq!(projects(&engine).len(), 3, "a, b and the unclassified conversation");

        let edit = ProjectEdit { name: Some("Alpha".into()), ..Default::default() };
        engine.edit(|admitted| admitted.edit_project(&a_id, &edit)).unwrap();
        engine.edit(|edit| edit.merge_project(&b_id, &a_id)).unwrap();
        engine.edit(|edit| edit.assign_session("claude-code", "s3", Some(&b_id))).unwrap();
        assert_eq!(projects(&engine), [(a_id.clone(), "Alpha".to_owned(), 3)]);
        assert!(matches!(
            engine.edit(|edit| edit.merge_project(&a_id, &b_id)),
            Err(EngineError::MergeIntoItself)
        ));
        assert!(matches!(
            engine.edit(|admitted| admitted.edit_project("", &edit)),
            Err(EngineError::NotAProject)
        ));

        // The index is rebuilt from the archive; the edits come from settings.db.
        drop(engine);
        for file in ["index.db", "index.db-wal", "index.db-shm"] {
            let _ = std::fs::remove_file(data.path().join(file));
        }
        let mut engine = self::engine(data.path(), home.path());
        index(&mut engine.store, &sessions);
        engine.sync().unwrap();
        assert_eq!(projects(&engine), [(a_id.clone(), "Alpha".to_owned(), 3)]);

        // A merge saved before a crash, with no conversation moved yet, is applied by the next sync.
        let c = dir(home.path(), "c");
        add(&mut engine.store, &[("s4", c.as_path())]);
        engine.sync().unwrap();
        engine.store.merge_project(&c.to_string_lossy(), &a_id).unwrap();
        engine.sync().unwrap();
        assert_eq!(projects(&engine), [(a_id.clone(), "Alpha".to_owned(), 4)]);
        assert!(!engine.reader().regroup_pending().unwrap());

        engine.edit(|admitted| admitted.edit_project(&a_id, &ProjectEdit { hidden: true, ..edit })).unwrap();
        assert!(projects(&engine).is_empty());
        assert_eq!(engine.reader().sessions(None, None, false, 10).unwrap().total, 0);
        assert_eq!(engine.reader().sessions(Some(&a_id), None, false, 10).unwrap().total, 4);
    }

    #[test]
    fn a_change_keeps_what_the_user_set_before_and_blank_text_puts_back_what_catch_finds() {
        let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let a = dir(home.path(), "a");
        let mut engine = engine(data.path(), home.path());
        add(&mut engine.store, &[("s1", a.as_path())]);
        engine.sync().unwrap();
        let a_id = a.to_string_lossy().into_owned();

        let listed = |engine: &Engine| {
            let project = engine.reader().projects().unwrap().remove(0);
            (project.name, project.color, project.purpose)
        };

        // One save makes every change it holds.
        let save = vec![
            ProjectChange::Name(Some("  Alpha ".into())),
            ProjectChange::Color(Some("blue".into())),
            ProjectChange::Purpose(Some("Ship it".into())),
        ];
        engine.edit(|edit| edit.change_project(&a_id, save)).unwrap();
        assert_eq!(listed(&engine), ("Alpha".into(), Some("blue".into()), Some("Ship it".into())));

        engine.edit(|edit| edit.change_project(&a_id, vec![ProjectChange::Hidden(true)])).unwrap();
        assert!(engine.reader().projects().unwrap().is_empty());
        let hidden = engine.reader().hidden_projects().unwrap();
        assert_eq!((hidden[0].id.as_str(), hidden[0].name.as_str()), (a_id.as_str(), "Alpha"));

        let save = vec![ProjectChange::Hidden(false), ProjectChange::Name(Some("   ".into()))];
        engine.edit(|edit| edit.change_project(&a_id, save)).unwrap();
        assert!(engine.reader().hidden_projects().unwrap().is_empty());
        assert_eq!(listed(&engine), ("a".into(), Some("blue".into()), Some("Ship it".into())));
        assert!(matches!(
            engine.edit(|edit| edit.change_project("", vec![ProjectChange::Hidden(true)])),
            Err(EngineError::NotAProject)
        ));
    }

    #[test]
    fn a_hidden_project_whose_conversations_are_all_archived_can_still_be_shown_again() {
        let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let a = dir(home.path(), "a");
        let mut engine = engine(data.path(), home.path());
        add(&mut engine.store, &[("s1", a.as_path())]);
        engine.sync().unwrap();
        let a_id = a.to_string_lossy().into_owned();
        engine.edit(|edit| edit.change_project(&a_id, vec![ProjectChange::Hidden(true)])).unwrap();
        engine.store.set_archived(FileKey { agent: "claude-code", path: "/s1.jsonl" }, true).unwrap();
        let sessions =
            |engine: &Engine, archived| engine.reader().sessions(None, None, archived, 10).unwrap().total;

        let hidden = engine.reader().hidden_projects().unwrap();
        let hidden: Vec<_> = hidden.iter().map(|p| (p.id.as_str(), p.session_count)).collect();
        assert_eq!(hidden, [(a_id.as_str(), 1)]);
        assert_eq!(sessions(&engine, true), 0, "a hidden project's conversations stay out");

        engine.edit(|edit| edit.change_project(&a_id, vec![ProjectChange::Hidden(false)])).unwrap();
        assert!(engine.reader().hidden_projects().unwrap().is_empty());
        // Shown again, its conversations are still archived: listed only when asked.
        assert!(engine.reader().projects().unwrap().is_empty());
        assert_eq!((sessions(&engine, false), sessions(&engine, true)), (0, 1));
    }

    #[test]
    fn merges_and_placements_are_listed_where_they_show_so_each_can_be_undone() {
        let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, b) = (dir(home.path(), "a"), dir(home.path(), "b"));
        let mut engine = engine(data.path(), home.path());
        add(&mut engine.store, &[("s1", a.as_path()), ("s2", b.as_path()), ("s3", home.path())]);
        engine.sync().unwrap();
        let (a_id, b_id) = (a.to_string_lossy().into_owned(), b.to_string_lossy().into_owned());
        let placed = |engine: &Engine, project: &str| -> Vec<String> {
            let placed = engine.reader().placed_by_hand(project).unwrap();
            placed.into_iter().map(|session| session.session_id).collect()
        };

        // A merged project keeps the name the user gave it, so the undo names it as the user does.
        engine
            .edit(|edit| edit.change_project(&b_id, vec![ProjectChange::Name(Some("Billing".into()))]))
            .unwrap();
        engine.edit(|edit| edit.merge_project(&b_id, &a_id)).unwrap();
        engine.edit(|edit| edit.assign_session("claude-code", "s3", Some(&a_id))).unwrap();
        // One read says what every project can undo; conversations grouped by their directory,
        // merged ones included, were not placed by hand.
        let changes = engine.reader().project_changes().unwrap();
        let merged = vec![MergedProject { id: b_id.clone(), name: "Billing".into() }];
        assert_eq!(changes, [ProjectChanges { project_id: a_id.clone(), merged, placed_by_hand: 1 }]);
        assert_eq!(placed(&engine, &a_id), ["s3"]);

        engine.edit(|edit| edit.unmerge_project(&b_id)).unwrap();
        engine.edit(|edit| edit.assign_session("claude-code", "s3", None)).unwrap();
        assert!(engine.reader().project_changes().unwrap().is_empty());
        assert!(placed(&engine, &a_id).is_empty());
        assert_eq!(projects(&engine).len(), 3, "a, b and the unclassified conversation again");
    }

    #[test]
    fn a_conversation_placed_by_hand_and_then_archived_can_still_be_moved_back() {
        let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let a = dir(home.path(), "a");
        let mut engine = engine(data.path(), home.path());
        add(&mut engine.store, &[("s1", a.as_path()), ("s2", home.path())]);
        engine.sync().unwrap();
        let a_id = a.to_string_lossy().into_owned();
        engine.edit(|edit| edit.assign_session("claude-code", "s2", Some(&a_id))).unwrap();
        engine.store.set_archived(FileKey { agent: "claude-code", path: "/s2.jsonl" }, true).unwrap();

        let listed = |archived| engine.reader().sessions(Some(&a_id), None, archived, 10).unwrap().total;
        assert_eq!((listed(false), listed(true)), (1, 2));
        let placed = engine.reader().placed_by_hand(&a_id).unwrap();
        assert_eq!(placed.iter().map(|s| s.session_id.as_str()).collect::<Vec<_>>(), ["s2"]);
    }

    #[test]
    fn a_conversation_without_a_working_directory_can_be_placed_by_hand() {
        let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let a = dir(home.path(), "a");
        let mut engine = engine(data.path(), home.path());
        add(&mut engine.store, &[("s1", a.as_path())]);
        // A sub-agent's thread read before its conversation's own file: no working directory yet.
        let cursor = Cursor {
            offset: 1,
            fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
            size: 1,
            modified: 0,
            compressed: false,
        };
        let key = FileKey { agent: "claude-code", path: "/s2/subagents/agent-1.jsonl" };
        engine.store.append(key, FileRole::Sidechain, &cursor, &["{}".to_owned()], 1).unwrap();
        let record = ParsedRecord {
            session_id: Some("s2".into()),
            events: vec![Event::Prompt { text: "subtask".into() }],
            ..Default::default()
        };
        for work in engine.store.reader().pending_index_work().unwrap() {
            engine.store.apply_index(&work, &[(0, record.clone())], 1).unwrap();
        }
        engine.sync().unwrap();
        let a_id = a.to_string_lossy().into_owned();
        assert_eq!(engine.reader().sessions(Some(""), None, false, 10).unwrap().total, 1);

        engine.edit(|edit| edit.assign_session("claude-code", "s2", Some(&a_id))).unwrap();
        assert_eq!(projects(&engine), [(a_id.clone(), "a".to_owned(), 2)]);
        engine.edit(|edit| edit.assign_session("claude-code", "s2", None)).unwrap();
        assert_eq!(engine.reader().sessions(Some(""), None, false, 10).unwrap().total, 1);

        // Once its working directory is known, the conversation is grouped by it.
        add(&mut engine.store, &[("s2", a.as_path())]);
        engine.sync().unwrap();
        assert_eq!(projects(&engine), [(a_id, "a".to_owned(), 2)]);
    }

    #[test]
    fn the_count_before_excluding_is_what_excluding_deletes() {
        let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (secret, open) = (dir(home.path(), "secret"), dir(home.path(), "open"));
        let below = dir(&secret, "app");
        let mut engine = engine(data.path(), home.path());
        add(&mut engine.store, &[("s1", &secret), ("s2", &below), ("s3", &open)]);
        engine.sync().unwrap();

        // The directory as a picker may give it, with a trailing separator.
        let picked = PathBuf::from(format!("{}/", secret.display()));
        assert_eq!(conversations_under(engine.reader(), &picked).unwrap(), 2);
        let stored = secret.to_string_lossy().into_owned();
        assert_eq!(
            engine.edit(|edit| edit.exclude_dir(&picked)).unwrap(),
            Excluded { dir: stored.clone(), deleted: 2 }
        );
        assert_eq!(engine.reader().excluded_dirs().unwrap(), [stored]);
        assert_eq!(conversations_under(engine.reader(), &picked).unwrap(), 0);
    }

    #[test]
    fn an_excluded_directory_keeps_nothing_now_or_after_later_syncs() {
        let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (secret, open) = (dir(home.path(), "secret"), dir(home.path(), "open"));
        let mut engine = engine(data.path(), home.path());
        add(&mut engine.store, &[("s1", &secret), ("s2", &open)]);
        engine.sync().unwrap();

        let trailing = PathBuf::from(format!("{}/", secret.display()));
        assert_eq!(engine.edit(|edit| edit.exclude_dir(&trailing)).unwrap().deleted, 1);
        let open_id = open.to_string_lossy().into_owned();
        assert_eq!(projects(&engine), [(open_id.clone(), "open".to_owned(), 1)]);

        // A conversation that starts there later is refused when it is indexed, before any
        // list or search shows it.
        let below = dir(&secret, "app");
        add(&mut engine.store, &[("s3", &below)]);
        assert!(
            engine.reader().search("prompt", 10).unwrap().iter().all(|hit| hit.session.session_id == "s2")
        );
        engine.sync().unwrap();
        assert_eq!(projects(&engine), [(open_id, "open".to_owned(), 1)]);

        engine.edit(|edit| edit.include_dir(&secret)).unwrap();
        let key = FileKey { agent: "claude-code", path: "/s1.jsonl" };
        assert!(engine.reader().file(key).unwrap().is_none(), "the next sync reads it again");
    }
}
