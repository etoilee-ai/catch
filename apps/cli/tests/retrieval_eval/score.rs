//! Ranks, attribution and the means the results report (fixtures/retrieval-eval/README.md).

use std::collections::BTreeMap;

use serde::Serialize;

use crate::task::{Evidence, Place, Task, name};

/// An agent reads the first conversations a search lists; ranks count up to here.
pub const CUTOFF: usize = 10;

/// What became of one evidence group for one query, in the README's order.
#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    NotRetained,
    Found(usize),
    Excluded,
    NotIndexed,
    NotFound,
}

impl Outcome {
    pub fn name(self) -> &'static str {
        match self {
            Self::NotRetained => "not_retained",
            Self::Found(_) => "found",
            Self::Excluded => "excluded",
            Self::NotIndexed => "not_indexed",
            Self::NotFound => "not_found",
        }
    }
}

/// What became of `group` when a search that reads `reads` listed `found` (agent, session id), in
/// order; `excluded` says which evidence search leaves out.
pub fn outcome(
    found: &[(String, String)],
    group: &[Evidence],
    excluded: impl Fn(&Evidence) -> bool,
    reads: &[Place],
) -> Outcome {
    let kept: Vec<&Evidence> = group.iter().filter(|evidence| evidence.place.kept()).collect();
    if kept.is_empty() {
        return Outcome::NotRetained;
    }
    let rank = |evidence: &&Evidence| {
        found.iter().position(|(agent, session)| *agent == evidence.agent && *session == evidence.session)
    };
    if let Some(rank) = kept.iter().filter_map(rank).min().filter(|&rank| rank < CUTOFF) {
        return Outcome::Found(rank + 1);
    }
    // Search cannot list what it leaves out, so only the alternatives it can list explain a miss.
    let visible: Vec<&Evidence> = kept.into_iter().filter(|evidence| !excluded(evidence)).collect();
    if visible.is_empty() {
        Outcome::Excluded
    } else if !visible.iter().any(|evidence| reads.contains(&evidence.place)) {
        Outcome::NotIndexed
    } else {
        Outcome::NotFound
    }
}

/// The share of the answer's facts found among the first conversations.
pub fn recall(evidence: &[Outcome]) -> f64 {
    let found = evidence.iter().filter(|outcome| matches!(outcome, Outcome::Found(_))).count();
    found as f64 / evidence.len() as f64
}

/// One over the rank of the first conversation holding any fact, 0 when none is listed in time.
pub fn reciprocal_rank(evidence: &[Outcome]) -> f64 {
    let first = evidence
        .iter()
        .filter_map(|outcome| if let Outcome::Found(rank) = outcome { Some(*rank) } else { None })
        .min();
    first.map_or(0.0, |rank| 1.0 / rank as f64)
}

#[derive(Serialize)]
pub struct Slice {
    pub slice: String,
    pub queries: u32,
    pub recall_at_10: f64,
    pub mrr_at_10: f64,
}

/// The mean scores of answerable queries, in all and by split, kind and language.
pub fn summary(scores: &[(&Task, f64, f64)]) -> Vec<Slice> {
    let mut slices: BTreeMap<(u8, String), Vec<(f64, f64)>> = BTreeMap::new();
    for &(task, recall, rank) in scores {
        for key in [
            (0, "all".to_owned()),
            (1, format!("split:{}", name(&task.split))),
            (2, format!("kind:{}", name(&task.kind))),
            (3, format!("language:{}", name(&task.language))),
        ] {
            slices.entry(key).or_default().push((recall, rank));
        }
    }
    slices
        .into_iter()
        .map(|((_, slice), scores)| {
            let count = scores.len() as f64;
            let mean = |pick: fn(&(f64, f64)) -> f64| rounded(scores.iter().map(pick).sum::<f64>() / count);
            Slice {
                slice,
                queries: u32::try_from(scores.len()).expect("few queries"),
                recall_at_10: mean(|score| score.0),
                mrr_at_10: mean(|score| score.1),
            }
        })
        .collect()
}

/// Three decimals, so the committed results stay readable and compare exactly.
pub fn rounded(value: f64) -> f64 {
    (value * 1000.0).round() / 1000.0
}

#[cfg(test)]
mod tests {
    use super::*;

    const PROMPTS: &[Place] = &[Place::Prompt];

    /// A search that listed conversations `s1` to `s{count}` in that order.
    fn listed(count: usize) -> Vec<(String, String)> {
        (1..=count).map(|rank| ("codex".to_owned(), format!("s{rank}"))).collect()
    }

    fn evidence(session: &str, place: Place) -> Evidence {
        Evidence { agent: "codex".into(), session: session.into(), place, quote: String::new(), path: None }
    }

    #[test]
    fn one_of_two_facts_at_rank_three_scores_half_recall_and_a_third_reciprocal_rank() {
        let found = listed(11);
        let groups = [vec![evidence("s3", Place::Prompt)], vec![evidence("elsewhere", Place::Prompt)]];
        let outcomes: Vec<Outcome> =
            groups.iter().map(|group| outcome(&found, group, |_| false, PROMPTS)).collect();
        assert_eq!(outcomes, [Outcome::Found(3), Outcome::NotFound]);
        assert_eq!(recall(&outcomes), 0.5);
        assert_eq!(reciprocal_rank(&outcomes), 1.0 / 3.0);
    }

    #[test]
    fn the_tenth_conversation_counts_and_the_eleventh_does_not() {
        let found = listed(11);
        assert_eq!(
            outcome(&found, &[evidence("s10", Place::Prompt)], |_| false, PROMPTS),
            Outcome::Found(10)
        );
        assert_eq!(outcome(&found, &[evidence("s11", Place::Prompt)], |_| false, PROMPTS), Outcome::NotFound);
        assert_eq!(reciprocal_rank(&[Outcome::Found(10)]), 0.1);
    }

    #[test]
    fn a_miss_is_excluded_only_when_search_can_list_no_kept_alternative() {
        let found = listed(3);
        let hidden = |evidence: &Evidence| evidence.session == "hidden";
        let prompts = [evidence("hidden", Place::Prompt), evidence("visible", Place::Prompt)];
        assert_eq!(outcome(&found, &prompts, hidden, PROMPTS), Outcome::NotFound);
        let reply = [evidence("hidden", Place::Prompt), evidence("visible", Place::Reply)];
        assert_eq!(outcome(&found, &reply, hidden, PROMPTS), Outcome::NotIndexed);
        let all = [evidence("hidden", Place::Prompt), evidence("hidden", Place::Reply)];
        assert_eq!(outcome(&found, &all, hidden, PROMPTS), Outcome::Excluded);
    }

    #[test]
    fn a_miss_is_not_indexed_only_when_the_search_does_not_read_where_the_answer_is() {
        let reply = [evidence("elsewhere", Place::Reply)];
        assert_eq!(outcome(&listed(3), &reply, |_| false, PROMPTS), Outcome::NotIndexed);
        let replies = [Place::Prompt, Place::Reply];
        assert_eq!(outcome(&listed(3), &reply, |_| false, &replies), Outcome::NotFound);
    }
}
