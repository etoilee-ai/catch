//! Other searches, measured on the same snapshot as `catch search`, and the report that compares
//! them (fixtures/retrieval-eval/README.md, "Candidates").

use catch_store::{Candidate, Reader};

use crate::score::{Outcome, Slice};
use crate::task::{Place, Task};
use crate::{Listed, Measured, QueryResult, first_appearances, measure};

/// `catch search`'s default limit (apps/cli/src/main.rs): candidates list as many rows.
const LIMIT: usize = 20;

/// A candidate and what it changes in `catch search`.
struct Named {
    name: &'static str,
    change: &'static str,
    candidate: Candidate,
}

const CURRENT: Candidate =
    Candidate { replies: true, any_term: true, relevance: true, per_conversation: true };

const CANDIDATES: [Named; 6] = [
    Named {
        name: "current",
        change: "none: prompts and replies holding any term, by bm25, a row per conversation",
        candidate: CURRENT,
    },
    Named {
        name: "prompts_only",
        change: "the user's prompts only",
        candidate: Candidate { replies: false, ..CURRENT },
    },
    Named {
        name: "every_term",
        change: "messages holding every term, not any",
        candidate: Candidate { any_term: false, ..CURRENT },
    },
    Named {
        name: "newest_first",
        change: "ordered newest first, not by bm25",
        candidate: Candidate { relevance: false, ..CURRENT },
    },
    Named {
        name: "per_message",
        change: "a row per matching message",
        candidate: Candidate { per_conversation: false, ..CURRENT },
    },
    Named {
        name: "previous",
        change: "all of the above: the search this one replaced",
        candidate: Candidate { replies: false, any_term: false, relevance: false, per_conversation: false },
    },
];

/// Measures every candidate on the snapshot `reader` reads and reports them side by side.
/// `current` must list what `catch_search` lists, or the comparison measures something else.
pub fn report(
    reader: &Reader,
    tasks: &[Task],
    catch_search: impl Fn(&str) -> Vec<Listed>,
    set: &str,
) -> String {
    for query in tasks.iter().flat_map(|task| &task.queries) {
        assert_eq!(
            listed(reader, query, CURRENT),
            catch_search(query),
            "`current` is `catch search {query}`"
        );
    }
    let measured: Vec<(&Named, Measured)> = CANDIDATES
        .iter()
        .map(|named| {
            let reads: &[Place] =
                if named.candidate.replies { &[Place::Prompt, Place::Reply] } else { &[Place::Prompt] };
            (named, measure(reader, tasks, reads, |query| listed(reader, query, named.candidate)))
        })
        .collect();
    render(set, &measured)
}

fn listed(reader: &Reader, query: &str, candidate: Candidate) -> Vec<Listed> {
    let rows = reader.candidate_search(query, candidate, LIMIT).expect("a candidate searches");
    first_appearances(
        rows.into_iter()
            .map(|row| Listed { conversation: (row.agent.0, row.session_id), every_word: row.every_word }),
    )
}

/// A score of a slice, as the report names it.
type Metric = (&'static str, fn(&Slice) -> f64);

fn render(set: &str, measured: &[(&Named, Measured)]) -> String {
    let current = &measured[0].1;
    let mut lines = vec![
        format!("# Candidate searches: {set}"),
        String::new(),
        format!("Generated from `{set}.json` by `apps/cli/tests/retrieval_eval/` (README.md); regenerate it"),
        "rather than edit it. `current` is what `catch search` does; every other candidate undoes one"
            .into(),
        "thing in it, except `previous`, the search it replaced, which undoes them all. Scores are means"
            .into(),
        format!("over the queries of answerable tasks, with the rows the CLI lists by default ({LIMIT}). A"),
        "no-answer query counts in the last column when a conversation listed is not marked as matching".into(),
        "only some words of the query: one of its messages holds every word.".into(),
        String::new(),
        "| Candidate | Change | Recall@10 | MRR@10 | No-answer queries listing any | Listing one not marked |"
            .into(),
        "|---|---|---:|---:|---:|---:|".into(),
    ];
    let metrics: [Metric; 2] =
        [("Recall@10", |slice| slice.recall_at_10), ("MRR@10", |slice| slice.mrr_at_10)];
    for (named, result) in measured {
        // A set of no_answer tasks alone has no query to score, only what search listed for them.
        let all = |(_, score): Metric| {
            result.summary.first().map_or("n/a".into(), |all| format!("{:.3}", score(all)))
        };
        let no_answer = &result.no_answer;
        lines.push(format!(
            "| {} | {} | {} | {} | {} of {} | {} of {} |",
            named.name,
            named.change,
            all(metrics[0]),
            all(metrics[1]),
            no_answer.returned_any,
            no_answer.queries,
            no_answer.returned_every_word,
            no_answer.queries
        ));
    }
    let header = |first: &str, rest: &str| {
        let names: Vec<&str> = measured.iter().map(|(named, _)| named.name).collect();
        let align = vec![rest; names.len()].join("|");
        [format!("| {first} | {} |", names.join(" | ")), format!("|---|{align}|")]
    };
    // Slices exist only when some query has an answer to score.
    let sliced: &[Metric] = if current.summary.is_empty() { &[] } else { &metrics };
    for &(metric, score) in sliced {
        lines.extend([String::new(), format!("## {metric} by slice"), String::new()]);
        lines.extend(header("Slice (queries)", "---:"));
        for (at, slice) in current.summary.iter().enumerate() {
            let scores: Vec<String> =
                measured.iter().map(|(_, result)| format!("{:.3}", score(&result.summary[at]))).collect();
            lines.push(format!("| {} ({}) | {} |", slice.slice, slice.queries, scores.join(" | ")));
        }
    }
    lines.extend([String::new(), "## Evidence groups by outcome".into(), String::new()]);
    lines.extend(header("Outcome", "---:"));
    for outcome in ["not_retained", "found", "excluded", "not_indexed", "not_found"] {
        let counts: Vec<String> =
            measured.iter().map(|(_, result)| result.attribution[outcome].to_string()).collect();
        lines.push(format!("| {outcome} | {} |", counts.join(" | ")));
    }
    lines.extend(changed_queries(measured));
    lines.join("\n") + "\n"
}

/// The queries for which some candidate's outcome differs from `current`'s.
fn changed_queries(measured: &[(&Named, Measured)]) -> Vec<String> {
    let mut lines = vec![
        String::new(),
        "## Queries a candidate changes".into(),
        String::new(),
        "A cell gives each evidence group's rank or why it was missed, or for a no-answer query how".into(),
        "many conversations were listed; `=` is the same as `current`.".into(),
        String::new(),
    ];
    let names: Vec<&str> = measured.iter().map(|(named, _)| named.name).collect();
    lines.push(format!("| Task | Query | {} |", names.join(" | ")));
    lines.push(format!("|---|---|{}|", vec!["---"; names.len()].join("|")));
    for at in 0..measured[0].1.queries.len() {
        let cells: Vec<String> = measured.iter().map(|(_, result)| cell(&result.queries[at])).collect();
        if cells.iter().all(|cell| *cell == cells[0]) {
            continue;
        }
        let shown: Vec<&str> = cells
            .iter()
            .enumerate()
            .map(|(i, cell)| if i > 0 && *cell == cells[0] { "=" } else { cell.as_str() })
            .collect();
        let query = &measured[0].1.queries[at];
        lines.push(format!(
            "| {} | {} | {} |",
            query.task,
            query.query.replace('|', "\\|"),
            shown.join(" | ")
        ));
    }
    lines
}

fn cell(query: &QueryResult) -> String {
    if query.evidence.is_empty() {
        return format!("{} listed", query.returned);
    }
    let outcomes: Vec<String> = query
        .evidence
        .iter()
        .map(|outcome| match outcome {
            Outcome::Found(rank) => rank.to_string(),
            other => other.name().to_owned(),
        })
        .collect();
    outcomes.join(", ")
}
