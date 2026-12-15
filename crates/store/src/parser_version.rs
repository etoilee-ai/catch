//! Parsing the archive again after an adapter's parser changes (ADR-0001 §3).

use rusqlite::{OptionalExtension, params};

use crate::{Result, Writer};

/// The version every adapter had when the index began recording parser versions. An index without
/// a version for an agent was built by it, even when the user skipped releases since.
const BASELINE: u32 = 1;

impl Writer {
    /// Resets the index progress of every file of `agent` when the parser `version` differs from
    /// the one that built its rows, so the next index pass parses them again from the archive,
    /// including files the agent has deleted. Returns whether it did.
    pub fn reparse_on_parser_change(&mut self, agent: &str, version: u32) -> Result<bool> {
        let tx = self.conn_mut().transaction()?;
        let recorded: Option<u32> = tx
            .query_row("SELECT version FROM idx.parser_version WHERE agent = ?1", [agent], |row| row.get(0))
            .optional()?;
        if recorded == Some(version) {
            return Ok(false);
        }
        let reset = recorded.unwrap_or(BASELINE) != version;
        // The reset and the new version commit together: a crash leaves either the old version,
        // which repeats the reset, or reset files, which the index pass picks up.
        if reset {
            tx.execute(
                "UPDATE idx.file_progress SET version = -1
                 WHERE file_id IN (SELECT id FROM source_file WHERE agent = ?1)",
                [agent],
            )?;
        }
        tx.execute(
            "INSERT INTO idx.parser_version (agent, version) VALUES (?1, ?2)
             ON CONFLICT (agent) DO UPDATE SET version = excluded.version",
            params![agent, version],
        )?;
        tx.commit()?;
        Ok(reset)
    }
}

#[cfg(test)]
mod tests {
    use catch_domain::{Event, FileRole, ParsedRecord};

    use crate::query::tests::{cursor, record};
    use crate::{FileKey, Writer};

    fn index(writer: &mut Writer, agent: &str, path: &str, prompt: &str) {
        let key = FileKey { agent, path };
        writer.append(key, FileRole::Main, &cursor(), &["{}".to_owned()], 1).unwrap();
        for work in writer.reader().pending_index_work().unwrap() {
            writer.apply_index(&work, &[(0, record(1, Event::Prompt { text: prompt.into() }))], 1).unwrap();
        }
    }

    #[test]
    fn a_changed_parser_version_resets_only_its_agents_files() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        index(&mut writer, "codex", "/c.jsonl", "codex prompt");
        index(&mut writer, "claude-code", "/a.jsonl", "claude prompt");
        assert!(!writer.reparse_on_parser_change("codex", 1).unwrap(), "version 1 built the existing rows");
        assert!(!writer.reparse_on_parser_change("claude-code", 1).unwrap());
        assert!(!writer.reparse_on_parser_change("codex", 1).unwrap());
        assert!(writer.reader().pending_index_work().unwrap().is_empty());

        assert!(writer.reparse_on_parser_change("codex", 2).unwrap());
        let work = writer.reader().pending_index_work().unwrap();
        assert_eq!(work.len(), 1);
        assert_eq!((work[0].agent.as_str(), work[0].from_seq, work[0].reset), ("codex", 0, true));
        assert!(!writer.reparse_on_parser_change("codex", 2).unwrap());
    }

    fn session_facts(writer: &Writer) -> (Option<String>, Option<String>, Option<String>) {
        writer
            .conn()
            .query_row("SELECT cwd, git_branch, project_id FROM idx.session", [], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .unwrap()
    }

    fn replay(writer: &mut Writer, cwd: &str) {
        let record = ParsedRecord {
            cwd: Some(cwd.into()),
            git_branch: Some("main".into()),
            ..record(1, Event::Prompt { text: "codex prompt".into() })
        };
        for work in writer.reader().pending_index_work().unwrap() {
            writer.apply_index(&work, &[(0, record.clone())], 1).unwrap();
        }
    }

    #[test]
    fn a_replay_sets_the_working_directory_and_branch_afresh_and_keeps_them_until_then() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        index(&mut writer, "codex", "/c.jsonl", "codex prompt");
        writer
            .conn()
            .execute("UPDATE idx.session SET git_branch = 'old', project_id = '/work/app'", [])
            .unwrap();
        let before = session_facts(&writer);
        assert!(writer.reparse_on_parser_change("codex", 2).unwrap());
        // Until a file is parsed again, as when the new parser fails on it, nothing changes.
        assert_eq!(session_facts(&writer), before);

        replay(&mut writer, "/work/app");
        let kept = session_facts(&writer);
        assert_eq!(
            (kept.1.as_deref(), kept.2.as_deref()),
            (Some("main"), Some("/work/app")),
            "same directory, same project"
        );

        assert!(writer.reparse_on_parser_change("codex", 3).unwrap());
        replay(&mut writer, "/work/corrected");
        assert_eq!(session_facts(&writer), (Some("/work/corrected".into()), Some("main".into()), None));
    }

    #[test]
    fn the_first_main_file_of_a_session_sets_its_facts_when_all_are_replayed() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let facts = |cwd: &str| ParsedRecord {
            cwd: Some(cwd.into()),
            git_branch: Some(cwd.trim_start_matches("/work/").into()),
            ..record(1, Event::Prompt { text: "prompt".into() })
        };
        let index_all = |writer: &mut Writer, first: &str, second: &str| {
            for work in writer.reader().pending_index_work().unwrap() {
                let cwd = if work.path == "/a.jsonl" { first } else { second };
                writer.apply_index(&work, &[(0, facts(cwd))], 1).unwrap();
            }
        };
        for path in ["/a.jsonl", "/b.jsonl"] {
            let key = FileKey { agent: "codex", path };
            writer.append(key, FileRole::Main, &cursor(), &["{}".to_owned()], 1).unwrap();
        }
        index_all(&mut writer, "/work/a", "/work/b");
        assert_eq!(session_facts(&writer).0.as_deref(), Some("/work/a"));

        assert!(writer.reparse_on_parser_change("codex", 2).unwrap());
        index_all(&mut writer, "/work/a2", "/work/b2");
        let replayed = session_facts(&writer);
        assert_eq!((replayed.0.as_deref(), replayed.1.as_deref()), (Some("/work/a2"), Some("a2")));
    }

    #[test]
    fn an_index_that_never_recorded_a_version_was_built_by_the_baseline() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        index(&mut writer, "codex", "/c.jsonl", "codex prompt");
        // A user who skipped every release that recorded versions upgrades straight to version 3.
        assert!(writer.reparse_on_parser_change("codex", 3).unwrap());
        let work = writer.reader().pending_index_work().unwrap();
        assert_eq!((work.len(), work[0].reset), (1, true));
    }
}
