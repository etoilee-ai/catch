//! Measures how well `catch search` leads an agent to the conversations that answer a question,
//! and `catch file` to the conversations that wrote selected lines of a file, over the task sets in
//! `fixtures/retrieval-eval`. The README there defines the task
//! formats, the unit and the attribution of every miss.

mod candidates;
mod score;
mod task;
mod trace;

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::process::Command;

use catch_store::Reader;
use serde::Serialize;
use serde::de::DeserializeOwned;
use tempfile::TempDir;

use crate::score::{CUTOFF, Outcome, Slice, outcome, recall, reciprocal_rank, summary};
use crate::task::{Copy, Evidence, Kind, Place, Task, TaskSet, check_corpus, check_task};

const README: &str = "fixtures/retrieval-eval/README.md";

#[test]
fn pilot_queries_find_the_conversations_their_results_record() {
    check("pilot");
}

/// Real history requires separately authorized manifests, tasks and baselines.
#[test]
#[ignore = "requires local SWE-chat inputs (fixtures/retrieval-eval/README.md)"]
fn swe_chat_queries_find_the_conversations_their_results_record() {
    check("swe-chat");
}

/// Other users' history, which only confirms a change against the acceptance threshold (README).
#[test]
#[ignore = "requires local SWE-chat inputs (fixtures/retrieval-eval/README.md)"]
fn swe_chat_holdout_queries_find_the_conversations_their_results_record() {
    check("swe-chat-holdout");
}

/// Selected lines of files that conversations of the SWE-chat dev set wrote, traced back to them.
#[test]
#[ignore = "requires local SWE-chat inputs (fixtures/retrieval-eval/README.md)"]
fn swe_chat_lines_lead_to_the_conversations_that_wrote_them() {
    trace::check("swe-chat-trace");
}

#[test]
fn a_set_of_questions_nothing_answers_still_reports_what_search_listed() {
    let (dir, mut set) = task_set::<TaskSet>("pilot");
    set.tasks.retain(|task| task.kind == Kind::NoAnswer);
    let snapshot = Snapshot::build(&dir, &set.home, set.corpus.as_deref());
    let catch = snapshot.catch();
    let report = candidates::report(&snapshot.reader, &set.tasks, |query| catch.search(query), "pilot");
    let current = report.lines().find(|line| line.starts_with("| current |")).expect("a row for current");
    assert!(current.ends_with("| n/a | n/a | 1 of 4 | 1 of 4 |"), "{current}");
}

#[derive(Serialize)]
struct Results {
    interface: &'static str,
    unit: &'static str,
    cutoff: usize,
    #[serde(flatten)]
    measured: Measured,
}

/// What a search found for every query of a task set.
#[derive(Serialize)]
struct Measured {
    summary: Vec<Slice>,
    no_answer: NoAnswer,
    attribution: BTreeMap<&'static str, u32>,
    queries: Vec<QueryResult>,
}

#[derive(Serialize, Default)]
struct NoAnswer {
    queries: u32,
    returned_any: u32,
    /// Queries that listed a conversation not marked as matching only some words of the query.
    returned_every_word: u32,
}

#[derive(Serialize)]
struct QueryResult {
    task: String,
    query: String,
    /// How many conversations the search listed.
    returned: usize,
    evidence: Vec<Outcome>,
}

/// The task set `name` and the directory its paths are relative to.
fn task_set<T: DeserializeOwned>(name: &str) -> (PathBuf, T) {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/retrieval-eval");
    let text = std::fs::read_to_string(dir.join(format!("{name}.json"))).expect(README);
    let set = serde_json::from_str(&text).unwrap_or_else(|err| panic!("{name}.json: {err} ({README})"));
    (dir, set)
}

/// A task set's agent home synced into Catch data of its own.
struct Snapshot {
    // Declared first so the database closes before the directories are removed.
    reader: Reader,
    home: TempDir,
    data: TempDir,
}

impl Snapshot {
    /// Copies `home` into a new home and syncs it; `corpus` lists the sessions it must hold.
    fn build(dir: &Path, home_copies: &[Copy], corpus: Option<&Path>) -> Self {
        let home = tempfile::tempdir().expect("temp dir");
        let data = tempfile::tempdir().expect("temp dir");
        for copy in home_copies {
            let from = dir.join(&copy.from);
            assert!(
                from.exists(),
                "{} is missing; a task set with a `corpus` downloads it first ({README})",
                from.display()
            );
            copy_into(&from, &home.path().join(&copy.to), &replacements(copy, home.path()));
        }
        let synced = Catch { home: home.path(), data: data.path() }.run(&["sync"]);
        assert!(!synced.contains("could not read"), "the snapshot must read every session file:\n{synced}");
        let reader = Reader::open(data.path()).expect("the snapshot opens");
        if let Some(list) = corpus {
            check_corpus(&reader, &dir.join(list));
        }
        Self { reader, home, data }
    }

    fn catch(&self) -> Catch<'_> {
        Catch { home: self.home.path(), data: self.data.path() }
    }
}

/// Builds the task set's snapshot, checks its annotations, measures every query and compares the
/// results with the committed ones.
fn check(name: &str) {
    let (dir, set) = task_set::<TaskSet>(name);
    let snapshot = Snapshot::build(&dir, &set.home, set.corpus.as_deref());
    let (reader, catch) = (&snapshot.reader, snapshot.catch());
    let mut ids = BTreeSet::new();
    for task in &set.tasks {
        assert!(ids.insert(task.id.as_str()), "{}: task ids are unique ({README})", task.id);
        check_task(reader, snapshot.home.path(), task);
    }
    let results = Results {
        interface: "catch search <query>, default limit",
        unit: "conversation, at the rank of its first hit",
        cutoff: CUTOFF,
        measured: measure(reader, &set.tasks, &[Place::Prompt, Place::Reply], |query| catch.search(query)),
    };
    let text = serde_json::to_string_pretty(&results).expect("results serialize") + "\n";
    compare(&dir.join(format!("{name}-results.json")), &text);
    let report = candidates::report(reader, &set.tasks, |query| catch.search(query), name);
    compare(&dir.join(format!("{name}-candidates.md")), &report);
}

/// Fails unless `path` holds `text`, after writing it there when asked to.
fn compare(path: &Path, text: &str) {
    if std::env::var_os("UPDATE_RETRIEVAL_EVAL").is_some() {
        std::fs::write(path, text).expect("results written");
    }
    let recorded = std::fs::read_to_string(path).unwrap_or_default();
    let file = path.file_name().expect("a results file").to_string_lossy();
    assert!(
        recorded == text,
        "{file} changed. If on purpose, run `UPDATE_RETRIEVAL_EVAL=1 cargo nextest run -p catch-cli --test retrieval_eval` and commit it ({README}).\n{text}"
    );
}

/// Each `replace` pair with `{home}` written as a JSON string writes it: agent files are JSON lines.
fn replacements(copy: &Copy, home: &Path) -> Vec<(String, String)> {
    let home = serde_json::to_string(&home.to_string_lossy()).expect("a path serializes");
    let home = home.trim_matches('"');
    copy.replace.iter().map(|(from, to)| (from.clone(), to.replace("{home}", home))).collect()
}

fn copy_into(from: &Path, to: &Path, replace: &[(String, String)]) {
    if from.is_dir() {
        std::fs::create_dir_all(to).expect("snapshot directory");
        for entry in std::fs::read_dir(from).expect("fixture directory") {
            let entry = entry.expect("fixture entry");
            copy_into(&entry.path(), &to.join(entry.file_name()), replace);
        }
        return;
    }
    std::fs::create_dir_all(to.parent().expect("a file has a directory")).expect("snapshot directory");
    if replace.is_empty() {
        std::fs::copy(from, to).expect("fixture copied");
    } else {
        let text = std::fs::read_to_string(from).expect("a fixture to rewrite is text");
        let text = replace.iter().fold(text, |text, (from, to)| text.replace(from.as_str(), to));
        std::fs::write(to, text).expect("fixture written");
    }
}

/// The `catch` binary on the snapshot, with every agent home inside it.
struct Catch<'a> {
    home: &'a Path,
    data: &'a Path,
}

impl Catch<'_> {
    /// The exit status and stdout of `catch` with `args`.
    fn exit(&self, args: &[&str]) -> (Option<i32>, String) {
        let output = Command::new(env!("CARGO_BIN_EXE_catch"))
            .args(args)
            .env("HOME", self.home)
            .env("USERPROFILE", self.home)
            .env("CATCH_DATA_DIR", self.data)
            .env("CLAUDE_CONFIG_DIR", self.home.join(".claude"))
            .env("CODEX_HOME", self.home.join(".codex"))
            .output()
            .expect("the catch binary runs");
        let code = output.status.code();
        assert!(code != Some(2), "catch {args:?}: {}", String::from_utf8_lossy(&output.stderr));
        (code, String::from_utf8(output.stdout).expect("UTF-8 output"))
    }

    fn run(&self, args: &[&str]) -> String {
        let (code, output) = self.exit(args);
        assert_eq!(code, Some(0), "catch {args:?}");
        output
    }

    /// The conversations `catch search` lists for `query` with its default limit.
    fn search(&self, query: &str) -> Vec<Listed> {
        let (code, output) = self.exit(&["--json", "search", query]);
        let found: serde_json::Value =
            serde_json::from_str(&output).expect("`catch search --json` prints JSON");
        let hits = found["hits"].as_array().expect("`catch search --json` lists hits");
        assert_eq!(code, Some(if hits.is_empty() { 1 } else { 0 }), "exit status 1 means nothing was found");
        first_appearances(hits.iter().map(|hit| {
            let field = |name: &str| hit[name].as_str().expect("a hit names its conversation").to_owned();
            let every_word = hit["every_word"].as_bool().expect("a hit says whether it matches every word");
            Listed { conversation: (field("agent"), field("session_id")), every_word }
        }))
    }
}

/// A conversation a search lists, as (agent, session id), and whether the search marks it as
/// matching only some words of the query.
#[derive(Debug, PartialEq)]
struct Listed {
    conversation: (String, String),
    every_word: bool,
}

/// Each conversation of `hits` once, where it first appears: the rank an agent sees it at.
fn first_appearances(hits: impl IntoIterator<Item = Listed>) -> Vec<Listed> {
    let mut found: Vec<Listed> = Vec::new();
    for hit in hits {
        if !found.iter().any(|listed| listed.conversation == hit.conversation) {
            found.push(hit);
        }
    }
    found
}

/// Runs every query of `tasks` through `search`, a search that reads `reads` and returns the
/// conversations it lists in order, and attributes each evidence group.
fn measure(
    reader: &Reader,
    tasks: &[Task],
    reads: &[Place],
    search: impl Fn(&str) -> Vec<Listed>,
) -> Measured {
    let hidden: BTreeSet<String> = reader
        .hidden_projects()
        .expect("hidden projects read")
        .into_iter()
        .map(|project| project.id)
        .collect();
    // Search leaves out archived conversations and hidden projects, as lists do.
    let excluded = |evidence: &Evidence| {
        let session = reader.session(&evidence.agent, &evidence.session).expect("session read");
        session.is_some_and(|session| session.archived || hidden.contains(&session.project_id))
    };
    let mut queries = Vec::new();
    let mut scores: Vec<(&Task, f64, f64)> = Vec::new();
    let mut no_answer = NoAnswer::default();
    let mut attribution: BTreeMap<&'static str, u32> =
        [Outcome::NotRetained, Outcome::Found(0), Outcome::Excluded, Outcome::NotIndexed, Outcome::NotFound]
            .into_iter()
            .map(|outcome| (outcome.name(), 0))
            .collect();
    for task in tasks {
        for query in &task.queries {
            let listed = search(query);
            let found: Vec<(String, String)> =
                listed.iter().map(|listed| listed.conversation.clone()).collect();
            let evidence: Vec<Outcome> =
                task.evidence.iter().map(|group| outcome(&found, group, excluded, reads)).collect();
            for outcome in &evidence {
                *attribution.entry(outcome.name()).or_default() += 1;
            }
            if task.kind == Kind::NoAnswer {
                no_answer.queries += 1;
                no_answer.returned_any += u32::from(!found.is_empty());
                no_answer.returned_every_word += u32::from(listed.iter().any(|listed| listed.every_word));
            } else {
                scores.push((task, recall(&evidence), reciprocal_rank(&evidence)));
            }
            queries.push(QueryResult {
                task: task.id.clone(),
                query: query.clone(),
                returned: found.len(),
                evidence,
            });
        }
    }
    Measured { summary: summary(&scores), no_answer, attribution, queries }
}
