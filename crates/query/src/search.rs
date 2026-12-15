//! Search conversation titles, the user's words, artifact names and project names (FR-12).

mod artifacts;
mod conversations;
pub use conversations::conversations;

use std::path::Path;

use catch_domain::{HostEnv, LeftOut, SearchResults, SearchTruncation};
use catch_store::{Listing, NameQuery, Reader, StoreError};

use crate::artifact::title::TitleCache;

/// At most this many conversations, prompts and artifacts are listed; the newest come first, so a longer query
/// narrows the rest down.
const LIMIT: usize = 50;

/// An app's interactive search, including the titles read so far from its documents.
pub struct Search {
    titles: TitleCache,
    instructions: Vec<&'static str>,
}

impl Search {
    pub fn new(instructions: Vec<&'static str>) -> Self {
        Self { titles: TitleCache::default(), instructions }
    }

    /// The newest matches in each scope and whether the result limit left out any visible hits.
    pub fn find<F: Fn(&Path) -> bool>(
        &self,
        reader: &Reader,
        host: &HostEnv,
        query: &str,
        read_policy: impl FnOnce() -> Result<F, StoreError>,
    ) -> Result<SearchResults, StoreError> {
        self.find_with_bodies(reader, host, query, false, read_policy)
    }

    pub fn find_with_bodies<F: Fn(&Path) -> bool>(
        &self,
        reader: &Reader,
        host: &HostEnv,
        query: &str,
        bodies: bool,
        read_policy: impl FnOnce() -> Result<F, StoreError>,
    ) -> Result<SearchResults, StoreError> {
        let Some(names) = NameQuery::new(query) else {
            return Ok(SearchResults::default());
        };
        let mut prompts = reader.search(query, LIMIT as u32 + 1)?;
        let (mut conversations, hidden_conversations) = reader.search_titles(&names, LIMIT + 1)?;
        let mut truncated = SearchTruncation {
            conversations: conversations.len() > LIMIT,
            prompts: prompts.len() > LIMIT,
            artifacts: false,
        };
        conversations.truncate(LIMIT);
        prompts.truncate(LIMIT);
        let (artifacts, hidden_artifacts, cut) =
            self.artifacts(reader, host, query, bodies, &read_policy()?, LIMIT)?;
        truncated.artifacts = cut;
        let projects = reader.projects_named(query, Listing::Shown)?;
        let left_out = LeftOut {
            conversations: hidden_conversations,
            prompts: reader.left_out_prompts(query)?,
            artifacts: hidden_artifacts,
            projects: u32::try_from(reader.projects_named(query, Listing::Hidden)?.len()).unwrap_or(u32::MAX),
        };
        Ok(SearchResults { conversations, prompts, artifacts, projects, left_out, truncated })
    }
}

#[cfg(test)]
mod tests {
    use catch_domain::{
        ArtifactKind, Cursor, Event, FileRole, Fingerprint, ParsedRecord, ProjectAssignment, ProjectEdit,
        WriteAction,
    };
    use catch_store::{FileKey, Writer};

    use super::*;

    fn read_policy() -> Result<impl Fn(&Path) -> bool, StoreError> {
        Ok(|_: &Path| true)
    }

    fn search(reader: &Reader, host: &HostEnv, query: &str) -> Result<SearchResults, StoreError> {
        Search::new(vec!["AGENTS.md", "CLAUDE.md"]).find(reader, host, query, read_policy)
    }

    /// Archives and indexes one file of session `s1`, run in `/work/app`, as a sync would.
    fn index(writer: &mut Writer, events: Vec<Event>) {
        index_session(writer, "s1", "/work/app", events);
        let app = ProjectAssignment::Project { root: "/work/app".into() };
        writer.set_projects(&[("claude-code".into(), "s1".into(), app)]).unwrap();
    }

    fn index_session(writer: &mut Writer, session: &str, cwd: &str, events: Vec<Event>) {
        let cursor = Cursor {
            offset: 1,
            fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
            size: 1,
            modified: 0,
            compressed: false,
        };
        let lines: Vec<String> = events.iter().map(|_| "{}".to_owned()).collect();
        let path = format!("/{session}.jsonl");
        writer
            .append(FileKey { agent: "claude-code", path: &path }, FileRole::Main, &cursor, &lines, 1)
            .unwrap();
        let records: Vec<ParsedRecord> = (10..)
            .zip(events)
            .map(|(at, event)| ParsedRecord {
                session_id: Some(session.into()),
                at: Some(at),
                cwd: Some(cwd.into()),
                events: vec![event],
                ..Default::default()
            })
            .collect();
        for work in writer.reader().pending_index_work().unwrap() {
            let parsed: Vec<(u64, ParsedRecord)> = (work.from_seq..).zip(records.iter().cloned()).collect();
            let next = work.from_seq + parsed.len() as u64;
            writer.apply_index(&work, &parsed, next).unwrap();
        }
    }

    #[test]
    fn a_search_lists_artifacts_by_name_but_not_code_or_samples() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let wrote = |path: &str| Event::FileWritten { path: path.into(), action: WriteAction::Created };
        index(
            &mut writer,
            vec![
                Event::Prompt { text: "写一份 report".into() },
                wrote("/work/app/docs/report.md"),
                wrote("/work/app/src/report.rs"),
                wrote("/work/app/tests/report.md"),
                wrote("/work/app/CLAUDE.md"),
            ],
        );
        let host = HostEnv { home: "/home/u".into(), vars: Default::default() };
        let found = search(writer.reader(), &host, "REPORT").unwrap();
        assert_eq!(found.prompts.len(), 1);
        let artifacts: Vec<_> =
            found.artifacts.iter().map(|a| (a.name.as_str(), a.kind, a.missing)).collect();
        // The file was never on this disk, so it shows as moved or deleted.
        assert_eq!(artifacts, [("report.md", ArtifactKind::Document, true)]);
        assert_eq!(found.artifacts[0].highlights, [(0, 6)]);
        assert_eq!(found.projects.len(), 0);
        assert!(search(writer.reader(), &host, "CLAUDE").unwrap().artifacts.is_empty());
        assert_eq!(search(writer.reader(), &host, "app").unwrap().projects[0].project.id, "/work/app");
        assert_eq!(search(writer.reader(), &host, "  ").unwrap(), SearchResults::default());
    }

    #[test]
    fn only_extra_visible_matches_mark_results_as_truncated() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let events = (0..=LIMIT)
            .flat_map(|index| {
                let topic = if index == 0 { "report" } else { "recent-report" };
                [
                    Event::Prompt { text: format!("{topic} {index}") },
                    Event::FileWritten {
                        path: format!("/work/app/docs/{topic}-{index}.md"),
                        action: WriteAction::Created,
                    },
                ]
            })
            .collect();
        index(&mut writer, events);
        let hidden_root = "/work/hidden";
        index_session(
            &mut writer,
            "hidden",
            hidden_root,
            vec![
                Event::Prompt { text: "recent report".into() },
                Event::FileWritten {
                    path: "/work/hidden/docs/recent-report.md".into(),
                    action: WriteAction::Created,
                },
            ],
        );
        writer
            .set_projects(&[(
                "claude-code".into(),
                "hidden".into(),
                ProjectAssignment::Project { root: hidden_root.into() },
            )])
            .unwrap();
        writer.edit_project(hidden_root, &ProjectEdit { hidden: true, ..Default::default() }).unwrap();

        let host = HostEnv { home: "/home/u".into(), vars: Default::default() };
        let exact = search(writer.reader(), &host, "recent report").unwrap();
        assert_eq!((exact.prompts.len(), exact.artifacts.len()), (LIMIT, LIMIT));
        assert_eq!(exact.truncated, SearchTruncation::default());
        assert_eq!((exact.left_out.prompts, exact.left_out.artifacts), (1, 1));

        let capped = search(writer.reader(), &host, "report").unwrap();
        assert_eq!((capped.prompts.len(), capped.artifacts.len()), (LIMIT, LIMIT));
        assert_eq!(
            capped.truncated,
            SearchTruncation { prompts: true, artifacts: true, ..SearchTruncation::default() }
        );
        assert_eq!((capped.left_out.prompts, capped.left_out.artifacts), (1, 1));
        assert!(capped.artifacts.iter().all(|hit| hit.name.starts_with("recent-report-")));
    }

    #[test]
    fn a_title_match_uses_the_current_artifact_and_its_last_writer() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("project");
        let tests = root.join("tests");
        std::fs::create_dir_all(&tests).unwrap();
        let notes = root.join("notes.md");
        let page = root.join("index.html");
        let sample = tests.join("sample.md");
        std::fs::write(&notes, "# Q3 销售 Notes").unwrap();
        std::fs::write(&page, "<title>Q3 销售 Report</title>").unwrap();
        std::fs::write(&sample, "# Q3 销售 Sample").unwrap();

        let mut writer = Writer::open(&dir.path().join("data")).unwrap();
        let cwd = root.to_str().unwrap();
        let write = |path: &Path| Event::FileWritten {
            path: path.to_str().unwrap().into(),
            action: WriteAction::Created,
        };
        index_session(&mut writer, "s1", cwd, vec![write(&sample), write(&page), write(&notes)]);
        let mut later = vec![Event::Prompt { text: "hello".into() }; 4];
        later.push(write(&notes));
        index_session(&mut writer, "s2", cwd, later);
        let project = ProjectAssignment::Project { root: cwd.into() };
        writer
            .set_projects(&[
                ("claude-code".into(), "s1".into(), project.clone()),
                ("claude-code".into(), "s2".into(), project),
            ])
            .unwrap();
        let host = HostEnv { home: dir.path().into(), vars: Default::default() };
        let search = Search::new(vec!["AGENTS.md", "CLAUDE.md"]);
        let found = search.find(writer.reader(), &host, "销售 q3", read_policy).unwrap();
        assert_eq!(found.artifacts.len(), 2);
        assert_eq!(found.artifacts[0].name, "Q3 销售 Notes");
        assert_eq!(found.artifacts[0].highlights, [(0, 2), (3, 5)]);
        assert_eq!(found.artifacts[0].session_id, "s2");
        assert_eq!(found.artifacts[1].name, "Q3 销售 Report");
        assert_eq!(search.find(writer.reader(), &host, "notes", read_policy).unwrap().artifacts.len(), 1);

        writer.edit_project(cwd, &ProjectEdit { hidden: true, ..Default::default() }).unwrap();
        let hidden = search.find(writer.reader(), &host, "销售 q3", read_policy).unwrap();
        assert!(hidden.artifacts.is_empty());
        assert_eq!(hidden.left_out.artifacts, 2);
        std::fs::remove_file(&notes).unwrap();
        assert_eq!(
            search.find(writer.reader(), &host, "销售 q3", read_policy).unwrap().left_out.artifacts,
            1
        );
        assert_eq!(
            search.find(writer.reader(), &host, "notes.md", read_policy).unwrap().left_out.artifacts,
            1
        );
    }

    /// NFR-02: results within 200 ms at 10,000 conversations. Building the data takes a while, so
    /// it runs on request: `cargo test --release -p catch-engine search_at_scale -- --ignored --nocapture`.
    #[test]
    #[ignore = "builds 10,000 conversations; run on request"]
    fn search_at_scale() {
        const SESSIONS: usize = 10_000;
        let words = [
            "修复",
            "登录",
            "页面",
            "白屏",
            "测试",
            "部署",
            "数据库",
            "迁移",
            "报告",
            "销售",
            "按月",
            "导出",
            "fix",
            "login",
            "deploy",
            "safari",
            "report",
            "invoice",
            "refactor",
            "cache",
            "query",
            "api",
        ];
        // Deterministic words, so every run measures the same data.
        let mut seed: u64 = 7;
        let mut word = || {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            words[(seed >> 33) as usize % words.len()]
        };
        let dir = tempfile::tempdir().unwrap();
        let path = std::env::var_os("CATCH_SCALE_DIR").map_or_else(|| dir.path().to_path_buf(), Into::into);
        let built = path.join("archive.db").exists();
        let mut writer = Writer::open(&path).unwrap();
        let mut assignments = Vec::new();
        let started = std::time::Instant::now();
        for n in (0..SESSIONS).filter(|_| !built) {
            let project = format!("/work/project-{}", n % 200);
            let mut events: Vec<Event> = (0..10)
                .map(|_| Event::Prompt { text: (0..12).map(|_| word()).collect::<Vec<_>>().join(" ") })
                .collect();
            events.extend((0..3).map(|k| Event::FileWritten {
                path: format!("{project}/docs/{}-{n}-{k}.md", word()),
                action: WriteAction::Created,
            }));
            let session = format!("s{n}");
            index_session(&mut writer, &session, &project, events);
            assignments.push((
                "claude-code".to_owned(),
                session,
                ProjectAssignment::Project { root: project },
            ));
        }
        if !built {
            writer.set_projects(&assignments).unwrap();
        }
        println!("built {SESSIONS} conversations in {:?}", started.elapsed());
        let search = Search::new(vec!["AGENTS.md", "CLAUDE.md"]);
        let host = HostEnv { home: "/home/u".into(), vars: Default::default() };
        for query in
            ["登录", "白屏 safari", "report", "数据库迁移", "invoice 销售", "project-17", "不存在的词"]
        {
            // The first search of a word also warms SQLite's cache, as typing does.
            let _ = search.find(writer.reader(), &host, query, read_policy).unwrap();
            let started = std::time::Instant::now();
            let found = search.find(writer.reader(), &host, query, read_policy).unwrap();
            println!(
                "{query:>12}: {:>4} prompts {:>3} artifacts {:>3} projects in {:?}",
                found.prompts.len(),
                found.artifacts.len(),
                found.projects.len(),
                started.elapsed()
            );
        }
    }
}
