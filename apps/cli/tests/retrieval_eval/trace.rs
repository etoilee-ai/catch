//! Tasks that trace selected lines of a file back to the conversations that wrote them, through
//! `catch file` and `catch file --lines` (fixtures/retrieval-eval/README.md, "Tracing lines").

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use catch_domain::LineSelection;
use catch_store::Reader;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::score::{CUTOFF, Outcome, recall, reciprocal_rank, rounded};
use crate::task::{Copy, Evidence, Place, check_evidence};
use crate::{Catch, README, Snapshot, compare, task_set};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TraceSet {
    home: Vec<Copy>,
    corpus: Option<PathBuf>,
    tasks: Vec<Trace>,
}

/// Lines `[first, last]` of the file, both included.
type Span = [u32; 2];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Trace {
    id: String,
    question: String,
    /// The file, from the home.
    file: String,
    /// The number of the first selected line.
    first: u32,
    /// The selected lines, as the file has them now.
    lines: Vec<String>,
    /// The conversations whose recorded writes left selected lines as they are now.
    writers: Vec<Writer>,
    /// The selected lines that hold something and that no recorded write left as they are now.
    #[serde(default)]
    unwritten: Vec<Span>,
    /// The selected lines whose writer depends on how a diff pairs lines that repeat, such as `}`
    /// or `</div>`. They are not scored.
    #[serde(default)]
    ambiguous: Vec<Span>,
    answer: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Writer {
    agent: String,
    session: String,
    /// The selected lines its writes left as they are now.
    lines: Vec<Span>,
    /// Where the conversation says what the lines are for, as a search task's evidence does.
    #[serde(rename = "in")]
    place: Place,
    quote: String,
}

/// A conversation, as (agent, session id).
type Conversation = (String, String);

impl Writer {
    fn conversation(&self) -> Conversation {
        (self.agent.clone(), self.session.clone())
    }
}

impl Trace {
    fn selection(&self) -> LineSelection {
        LineSelection { first: self.first, lines: self.lines.clone() }
    }

    fn last(&self) -> u32 {
        self.first + u32::try_from(self.lines.len()).expect("few lines") - 1
    }

    fn writer_of(&self, number: u32) -> Option<&Writer> {
        self.writers.iter().find(|writer| within(&writer.lines, number))
    }

    /// The counted selected lines whose writer is not ambiguous.
    fn scored(&self) -> Vec<u32> {
        self.selection().counted().into_iter().filter(|&n| !within(&self.ambiguous, n)).collect()
    }
}

fn within(spans: &[Span], number: u32) -> bool {
    spans.iter().any(|&[first, last]| (first..=last).contains(&number))
}

#[derive(Serialize)]
struct Results {
    unit: &'static str,
    cutoff: usize,
    summary: Vec<Summary>,
    /// Every counted selected line, by what `--lines` said of it.
    lines: Totals,
    tasks: Vec<TaskResult>,
}

#[derive(Serialize)]
struct Summary {
    interface: &'static str,
    tasks: usize,
    recall_at_10: f64,
    mrr_at_10: f64,
    /// Conversations listed, on average.
    listed: f64,
    /// Conversations among the first ten that wrote none of the selected lines, on average.
    others: f64,
}

#[derive(Serialize)]
struct Totals {
    counted: usize,
    /// Counted lines whose writer is ambiguous; the outcomes leave them out.
    ambiguous: usize,
    #[serde(flatten)]
    by_line: ByLine<usize>,
}

#[derive(Serialize)]
struct TaskResult {
    task: String,
    file: Listing,
    lines: Listing,
    /// The scored selected lines by what `--lines` said of them.
    by_line: ByLine<String>,
}

/// What `catch file` or `catch file --lines` listed for a task.
#[derive(Serialize)]
struct Listing {
    listed: usize,
    /// Each writer's rank, in the task's order; none when it was not listed.
    writers: Vec<Option<usize>>,
    /// Conversations among the first ten that wrote none of the selected lines.
    others: usize,
}

/// Each scored selected line in one outcome (README).
#[derive(Serialize, Default)]
struct ByLine<T> {
    /// `--lines` names its writer alone.
    attributed: T,
    /// It names its writer and other conversations.
    shared: T,
    /// It names other conversations only.
    misattributed: T,
    /// It names no conversation.
    missed: T,
    /// No recorded write wrote it, and `--lines` names no conversation.
    unwritten_unmatched: T,
    /// No recorded write wrote it, yet `--lines` names a conversation.
    unwritten_claimed: T,
}

impl ByLine<usize> {
    fn add(&mut self, lines: &ByLine<Vec<u32>>) {
        self.attributed += lines.attributed.len();
        self.shared += lines.shared.len();
        self.misattributed += lines.misattributed.len();
        self.missed += lines.missed.len();
        self.unwritten_unmatched += lines.unwritten_unmatched.len();
        self.unwritten_claimed += lines.unwritten_claimed.len();
    }
}

impl<T> ByLine<T> {
    fn map<U>(&self, f: impl Fn(&T) -> U) -> ByLine<U> {
        ByLine {
            attributed: f(&self.attributed),
            shared: f(&self.shared),
            misattributed: f(&self.misattributed),
            missed: f(&self.missed),
            unwritten_unmatched: f(&self.unwritten_unmatched),
            unwritten_claimed: f(&self.unwritten_claimed),
        }
    }
}

/// Builds the trace set's snapshot, checks its annotations, measures every task through both
/// interfaces and compares the results with the committed ones.
pub fn check(name: &str) {
    let (dir, set) = task_set::<TraceSet>(name);
    let snapshot = Snapshot::build(&dir, &set.home, set.corpus.as_deref());
    let (catch, home) = (snapshot.catch(), snapshot.home.path());
    let mut ids = BTreeSet::new();
    let mut measured = Vec::new();
    for trace in &set.tasks {
        assert!(ids.insert(trace.id.as_str()), "{}: task ids are unique ({README})", trace.id);
        check_trace(&snapshot.reader, home, &catch, trace);
        measured.push(measure(home, &catch, trace));
    }
    let counted: usize = set.tasks.iter().map(|trace| trace.selection().counted().len()).sum();
    let scored: usize = set.tasks.iter().map(|trace| trace.scored().len()).sum();
    let mut totals = Totals { counted, ambiguous: counted - scored, by_line: ByLine::default() };
    for (_, lines) in &measured {
        totals.by_line.add(lines);
    }
    let tasks: Vec<TaskResult> = measured.into_iter().map(|(result, _)| result).collect();
    let results = Results {
        unit: "conversation, at the rank it is listed",
        cutoff: CUTOFF,
        summary: vec![
            summary("catch file <path>", tasks.iter().map(|task| &task.file)),
            summary("catch file <path> --lines <first>-<last>", tasks.iter().map(|task| &task.lines)),
        ],
        lines: totals,
        tasks,
    };
    let text = serde_json::to_string_pretty(&results).expect("results serialize") + "\n";
    compare(&dir.join(format!("{name}-results.json")), &text);
}

/// Fails when a task is malformed, a writer does not say what its quote says where it says, or a
/// line a writer is said to have left is not one its recorded changes added. Lines are compared
/// without whitespace, as `git blame -w` credits a line: re-indenting it leaves it its writer.
fn check_trace(reader: &Reader, home: &Path, catch: &Catch<'_>, trace: &Trace) {
    let id = &trace.id;
    assert!(
        !trace.question.trim().is_empty() && !trace.answer.trim().is_empty(),
        "{id}: question and answer ({README})"
    );
    let counted = trace.selection().counted();
    assert!(trace.first > 0 && !counted.is_empty(), "{id}: lines from 1, some not blank ({README})");
    let spans =
        trace.writers.iter().flat_map(|writer| &writer.lines).chain(&trace.unwritten).chain(&trace.ambiguous);
    for &[first, last] in spans {
        assert!(
            trace.first <= first && first <= last && last <= trace.last(),
            "{id}: {first}-{last} is not within the selection ({README})"
        );
    }
    for &number in &counted {
        let writers = trace.writers.iter().filter(|writer| within(&writer.lines, number)).count();
        let others = [&trace.unwritten, &trace.ambiguous].into_iter().filter(|spans| within(spans, number));
        let claims = writers + others.count();
        assert_eq!(
            claims, 1,
            "{id}: line {number} needs one writer or to be unwritten or ambiguous ({README})"
        );
    }
    let added = added_by(catch, &home.join(&trace.file));
    let mut seen = BTreeSet::new();
    for writer in &trace.writers {
        let session = &writer.session;
        assert!(seen.insert(writer.conversation()), "{id}: {session} is named twice ({README})");
        assert!(
            matches!(writer.place, Place::Prompt | Place::Reply),
            "{id}: {session} is quoted from a prompt or a reply ({README})"
        );
        let evidence = Evidence {
            agent: writer.agent.clone(),
            session: session.clone(),
            place: writer.place,
            quote: writer.quote.clone(),
            path: None,
        };
        check_evidence(reader, home, id, &evidence);
        let its = added.get(&writer.conversation());
        let wrote: Vec<u32> = counted.iter().copied().filter(|&n| within(&writer.lines, n)).collect();
        assert!(!wrote.is_empty(), "{id}: {session} wrote no counted line ({README})");
        for number in wrote {
            let text = &trace.lines[(number - trace.first) as usize];
            assert!(
                its.is_some_and(|lines| lines.contains(&loose(text))),
                "{id}: no recorded change of {session} added line {number}, {text:?} ({README})"
            );
        }
    }
}

/// The lines each conversation's recorded changes added to the file at `path`, without whitespace,
/// as `catch file --diff` reads them from its session files.
fn added_by(catch: &Catch<'_>, path: &Path) -> BTreeMap<Conversation, BTreeSet<String>> {
    let history = json(catch, &["file", path.to_str().expect("a UTF-8 home"), "--diff"]);
    let mut added: BTreeMap<Conversation, BTreeSet<String>> = BTreeMap::new();
    for found in history["conversations"].as_array().expect("`catch file` lists conversations") {
        let lines = found["writes"]
            .as_array()
            .expect("a conversation lists its writes")
            .iter()
            .filter_map(|write| write["diff"]["hunks"].as_array())
            .flatten()
            .flat_map(|hunk| hunk["lines"].as_array().expect("a hunk lists its lines"))
            .filter_map(|line| line.as_str()?.strip_prefix('+'));
        added.entry(conversation(found)).or_default().extend(lines.map(loose));
    }
    added
}

fn loose(line: &str) -> String {
    line.split_whitespace().collect()
}

/// Writes the selected lines at their numbers in the file, after blank lines, which match nothing:
/// `--lines` reads only the lines selected. Then lists what each interface lists.
fn measure(home: &Path, catch: &Catch<'_>, trace: &Trace) -> (TaskResult, ByLine<Vec<u32>>) {
    let path = home.join(&trace.file);
    std::fs::create_dir_all(path.parent().expect("a file has a directory")).expect("file directory");
    let blank = "\n".repeat(trace.first as usize - 1);
    std::fs::write(&path, format!("{blank}{}\n", trace.lines.join("\n"))).expect("selection written");
    let path = path.to_str().expect("a UTF-8 home");

    let history = json(catch, &["file", path]);
    let elsewhere = history["other_worktrees"].as_array().expect("`catch file` lists other worktrees");
    let in_file = history["conversations"].as_array().expect("`catch file` lists conversations");
    let file =
        listed(in_file.iter().chain(elsewhere.iter().flat_map(|other| {
            other["conversations"].as_array().expect("a worktree lists its conversations")
        })));

    let range = format!("{}-{}", trace.first, trace.last());
    let matched = json(catch, &["file", path, "--lines", &range]);
    let found = matched["conversations"].as_array().expect("`--lines` lists conversations");
    let mut claims: BTreeMap<u32, BTreeSet<Conversation>> = BTreeMap::new();
    for conversation_found in found {
        for write in conversation_found["writes"].as_array().expect("a conversation lists its writes") {
            for how in ["exact", "ignoring_whitespace", "by_fingerprint"] {
                let numbers = write[how].as_array().expect("a write lists the lines it added");
                for number in numbers {
                    let number = u32::try_from(number.as_u64().expect("a line number")).expect("a line");
                    claims.entry(number).or_default().insert(conversation(conversation_found));
                }
            }
        }
    }
    let lines = listed(found.iter());
    let by_line = by_line(trace, &claims);
    let result = TaskResult {
        task: trace.id.clone(),
        file: listing(trace, &file),
        lines: listing(trace, &lines),
        by_line: by_line.map(|numbers| spans(numbers)),
    };
    (result, by_line)
}

fn json(catch: &Catch<'_>, args: &[&str]) -> Value {
    let output = catch.run(&[&["--json"], args].concat());
    serde_json::from_str(&output).expect("`catch --json` prints JSON")
}

fn conversation(found: &Value) -> Conversation {
    let field = |name: &str| found[name].as_str().expect("a conversation is named").to_owned();
    (field("agent"), field("session_id"))
}

/// Each conversation once, where it first appears: one that wrote in several worktrees appears
/// once for each.
fn listed<'a>(found: impl Iterator<Item = &'a Value>) -> Vec<Conversation> {
    let mut listed: Vec<Conversation> = Vec::new();
    for conversation in found.map(conversation) {
        if !listed.contains(&conversation) {
            listed.push(conversation);
        }
    }
    listed
}

fn listing(trace: &Trace, listed: &[Conversation]) -> Listing {
    let writers: Vec<Conversation> = trace.writers.iter().map(Writer::conversation).collect();
    Listing {
        listed: listed.len(),
        writers: writers
            .iter()
            .map(|writer| listed.iter().position(|found| found == writer).map(|at| at + 1))
            .collect(),
        others: listed.iter().take(CUTOFF).filter(|found| !writers.contains(found)).count(),
    }
}

fn by_line(trace: &Trace, claims: &BTreeMap<u32, BTreeSet<Conversation>>) -> ByLine<Vec<u32>> {
    let mut lines = ByLine::<Vec<u32>>::default();
    let none = BTreeSet::new();
    for number in trace.scored() {
        let claimed = claims.get(&number).unwrap_or(&none);
        let outcome = match trace.writer_of(number) {
            Some(writer) if claimed.contains(&writer.conversation()) => {
                if claimed.len() == 1 {
                    &mut lines.attributed
                } else {
                    &mut lines.shared
                }
            }
            Some(_) if claimed.is_empty() => &mut lines.missed,
            Some(_) => &mut lines.misattributed,
            None if claimed.is_empty() => &mut lines.unwritten_unmatched,
            None => &mut lines.unwritten_claimed,
        };
        outcome.push(number);
    }
    lines
}

fn summary<'a>(interface: &'static str, listings: impl Iterator<Item = &'a Listing>) -> Summary {
    let listings: Vec<&Listing> = listings.collect();
    let count = listings.len() as f64;
    let mean =
        |score: &dyn Fn(&Listing) -> f64| rounded(listings.iter().map(|l| score(l)).sum::<f64>() / count);
    let outcomes = |listing: &Listing| -> Vec<Outcome> {
        let found = |rank: &Option<usize>| match rank {
            Some(rank) if *rank <= CUTOFF => Outcome::Found(*rank),
            _ => Outcome::NotFound,
        };
        listing.writers.iter().map(found).collect()
    };
    Summary {
        interface,
        tasks: listings.len(),
        recall_at_10: mean(&|listing| recall(&outcomes(listing))),
        mrr_at_10: mean(&|listing| reciprocal_rank(&outcomes(listing))),
        listed: mean(&|listing| listing.listed as f64),
        others: mean(&|listing| listing.others as f64),
    }
}

/// Line numbers as spans, such as `12-15, 18`.
fn spans(numbers: &[u32]) -> String {
    let mut spans: Vec<(u32, u32)> = Vec::new();
    for &number in numbers {
        match spans.last_mut() {
            Some((_, last)) if *last + 1 == number => *last = number,
            _ => spans.push((number, number)),
        }
    }
    let span = |&(first, last): &(u32, u32)| {
        if first == last { first.to_string() } else { format!("{first}-{last}") }
    };
    spans.iter().map(span).collect::<Vec<_>>().join(", ")
}
