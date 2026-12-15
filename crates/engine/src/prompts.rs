//! 我的提示词: every prompt the user sent, verbatim, and 常用 — the sentences they sent again and
//! again, found by comparing their words with a fixed rule and never by a model, plus the ones they
//! marked themselves (PRD 复用提示词).
//!
//! Two prompts are the same sentence when, with punctuation and whitespace taken out, full-width
//! letters and digits folded and case ignored, they are equal; or, for sentences of at least
//! [`SIMILAR_FROM`] characters, when at least [`SIMILARITY`] of their pairs of adjacent characters
//! are shared (Jaccard), so a changed word or two still counts. A sentence is repeated once it was
//! sent [`REPEATED`] times and has at least [`MIN_WORDS`] words, so 继续, 好的 and short commands
//! never are.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};

use catch_domain::{CommonPrompt, Event, MyPrompts, ParsedRecord, Prompt};
use catch_store::{PromptChoice, PromptDecision, Reader, StoredPrompt};
use xxhash_rust::xxh3::xxh3_128;

use crate::{Edit, EngineError};

/// Times a sentence is sent before it is common on its own.
const REPEATED: u32 = 3;
/// Words a repeated sentence needs: a Chinese, Japanese or Korean character counts as a word, and
/// so does a run of Latin letters or digits.
const MIN_WORDS: usize = 6;
/// Sentences shorter than this many characters, once compared as above, are the same only when
/// equal: a changed character is a large part of them.
const SIMILAR_FROM: usize = 12;
/// The share of adjacent character pairs two longer sentences must have in common.
const SIMILARITY: f64 = 0.8;

/// Everything 我的提示词 lists, with what the user decided applied.
pub fn my_prompts(reader: &Reader) -> catch_store::Result<MyPrompts> {
    let prompts = reader.user_prompts()?;
    let analysis = Analysis::of(&prompts, &reader.prompt_choices()?);
    Ok(analysis.listed(prompts))
}

impl Edit<'_> {
    /// Puts `sentence` in 常用 or takes it out, as one decision recorded for every wording of it:
    /// a repeated sentence is taken out or put back, any other marked or unmarked. The recorded
    /// wordings start the groups (see [`group`]), so a decision holds whichever wording is sent
    /// most, and no wording carries it to another sentence. Putting back and unmarking are
    /// decisions too, and the latest about a sentence wins, so a wording hidden at the time does not
    /// bring an older one back when it is shown again.
    pub fn set_prompt_common(&mut self, sentence: &str, common: bool) -> Result<(), EngineError> {
        let reader = self.engine.reader();
        let prompts = reader.user_prompts()?;
        let analysis = Analysis::of(&prompts, &reader.prompt_choices()?);
        let (sentences, repeated) = match analysis.group_of(sentence) {
            Some(group) => (analysis.members(group), analysis.is_repeated(group)),
            None => (vec![sentence.to_owned()], false),
        };
        let choice = match (repeated, common) {
            (true, false) => PromptChoice::Removed,
            (false, true) => PromptChoice::Marked,
            (true, true) | (false, false) => PromptChoice::Automatic,
        };
        Ok(self.engine.store.set_prompt_choice(&sentences, choice)?)
    }
}

/// A prompt's characters as sentences are compared: letters and digits only, full-width forms
/// folded to ASCII, lower case.
fn compared(text: &str) -> Vec<char> {
    text.chars()
        .map(|c| match c {
            // Full-width ASCII (Ａ, ３) as typed by Chinese input methods.
            '\u{FF01}'..='\u{FF5E}' => char::from_u32(c as u32 - 0xFEE0).unwrap_or(c),
            _ => c,
        })
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn words(text: &str) -> usize {
    let mut count = 0;
    let mut in_latin = false;
    for c in text.chars() {
        let latin = c.is_ascii_alphanumeric();
        if c.is_alphanumeric() && (!latin || !in_latin) {
            count += 1;
        }
        in_latin = latin;
    }
    count
}

/// The key a sentence is stored under, so settings never hold the user's words.
fn key(chars: &[char]) -> String {
    format!("{:032x}", xxh3_128(chars.iter().collect::<String>().as_bytes()))
}

/// Keeps decisions made before an adapter corrected the wording of this source record.
pub(crate) fn choice_alias(record: &ParsedRecord) -> Option<(String, String)> {
    let previous = record.previous_prompt.as_deref()?;
    let corrected = record.events.iter().find_map(|event| match event {
        Event::Prompt { text } => Some(text),
        _ => None,
    })?;
    let (previous, corrected) = (key(&compared(previous)), key(&compared(corrected)));
    (previous != corrected).then_some((previous, corrected))
}

/// One wording: the prompts whose compared characters are equal.
struct Wording {
    key: String,
    chars: Vec<char>,
    count: u32,
    /// Index in the prompts, most recent first, of the last time it was sent.
    latest: usize,
    /// Index of the first time it was sent: the largest, as prompts are most recent first.
    first: usize,
    /// Words of the last time it was sent.
    words: usize,
}

/// The order wordings are grouped and shown in: most sent first and, between equals, the one sent
/// first, so a sentence keeps its first wording until another is sent more.
fn rank(wording: &Wording) -> (Reverse<u32>, Reverse<usize>) {
    (Reverse(wording.count), Reverse(wording.first))
}

/// A sentence: wordings that count as the same.
struct Group {
    /// Its wordings in [`rank`] order.
    wordings: Vec<usize>,
    count: u32,
    /// Index of the last time it was sent, among the prompts most recent first.
    latest: usize,
    /// The latest decision recorded for any wording of it, which decides for all of them.
    decision: Option<PromptDecision>,
}

struct Analysis {
    wordings: Vec<Wording>,
    by_key: HashMap<String, usize>,
    /// The wording of each prompt.
    of_prompt: Vec<usize>,
    /// The group of each wording, numbered by the wording that started it.
    group: Vec<usize>,
    groups: HashMap<usize, Group>,
}

impl Analysis {
    fn of(prompts: &[StoredPrompt], choices: &HashMap<String, PromptDecision>) -> Self {
        let mut wordings: Vec<Wording> = Vec::new();
        let mut by_key = HashMap::new();
        let mut of_prompt = Vec::with_capacity(prompts.len());
        for (index, prompt) in prompts.iter().enumerate() {
            let chars = compared(&prompt.text);
            let key = key(&chars);
            let wording = *by_key.entry(key.clone()).or_insert_with(|| {
                let words = words(&prompt.text);
                wordings.push(Wording { key, chars, count: 0, latest: index, first: index, words });
                wordings.len() - 1
            });
            wordings[wording].count += 1;
            wordings[wording].first = index;
            of_prompt.push(wording);
        }
        let chosen: Vec<bool> = wordings.iter().map(|wording| choices.contains_key(&wording.key)).collect();
        let group = group(&wordings, &chosen);
        let mut groups: HashMap<usize, Group> = HashMap::new();
        for (w, &g) in group.iter().enumerate() {
            let wording = &wordings[w];
            let entry = groups.entry(g).or_insert(Group {
                wordings: Vec::new(),
                count: 0,
                latest: wording.latest,
                decision: None,
            });
            entry.wordings.push(w);
            entry.count += wording.count;
            entry.latest = entry.latest.min(wording.latest);
            if let Some(&decision) = choices.get(&wording.key)
                && entry.decision.is_none_or(|latest| decision.decided > latest.decided)
            {
                entry.decision = Some(decision);
            }
        }
        for entry in groups.values_mut() {
            entry.wordings.sort_by_key(|&w| rank(&wordings[w]));
        }
        Self { wordings, by_key, of_prompt, group, groups }
    }

    fn group_of(&self, sentence: &str) -> Option<usize> {
        self.by_key.get(sentence).map(|&wording| self.group[wording])
    }

    fn members(&self, group: usize) -> Vec<String> {
        self.groups[&group].wordings.iter().map(|&w| self.wordings[w].key.clone()).collect()
    }

    fn is_repeated(&self, group: usize) -> bool {
        self.groups[&group].count >= REPEATED && self.wordings[group].words >= MIN_WORDS
    }

    fn choice(&self, group: usize) -> Option<PromptChoice> {
        self.groups[&group].decision.map(|decision| decision.choice)
    }

    /// Repeated and not taken out by the user.
    fn is_shown(&self, group: usize) -> bool {
        self.is_repeated(group) && self.choice(group) != Some(PromptChoice::Removed)
    }

    fn is_marked(&self, group: usize) -> bool {
        self.choice(group) == Some(PromptChoice::Marked)
    }

    fn listed(&self, stored: Vec<StoredPrompt>) -> MyPrompts {
        let prompts: Vec<Prompt> = stored
            .into_iter()
            .zip(&self.of_prompt)
            .map(|(prompt, &wording)| Prompt {
                sentence: self.wordings[self.group[wording]].key.clone(),
                common: self.is_marked(self.group[wording]) || self.is_shown(self.group[wording]),
                agent: prompt.agent,
                session_id: prompt.session_id,
                record_id: prompt.record_id,
                project_id: prompt.project_id,
                text: prompt.text,
                at: prompt.at,
            })
            .collect();
        let mut repeated: Vec<usize> = self.groups.keys().copied().filter(|&g| self.is_shown(g)).collect();
        // Most often sent first; equal counts by the last time sent.
        repeated.sort_by_key(|&g| (Reverse(self.groups[&g].count), self.groups[&g].latest));
        // Where each repeated sentence was sent, most recent first, in one pass over the prompts.
        let mut sent_in: HashMap<usize, Vec<String>> = repeated.iter().map(|&g| (g, Vec::new())).collect();
        for (prompt, &wording) in prompts.iter().zip(&self.of_prompt) {
            if let Some(projects) = sent_in.get_mut(&self.group[wording])
                && !projects.contains(&prompt.project_id)
            {
                projects.push(prompt.project_id.clone());
            }
        }
        let mut common: Vec<CommonPrompt> = repeated
            .iter()
            .map(|&g| {
                let group = &self.groups[&g];
                let latest = |w: &usize| prompts[self.wordings[*w].latest].text.clone();
                CommonPrompt::Repeated {
                    sentence: self.wordings[g].key.clone(),
                    text: latest(&group.wordings[0]),
                    count: group.count,
                    variants: group.wordings[1..].iter().map(latest).collect(),
                    last_at: prompts[group.latest].at,
                    project_ids: sent_in.remove(&g).unwrap_or_default(),
                }
            })
            .collect();
        // A marked sentence already listed as repeated is listed once; the others as last sent,
        // most recent first.
        let mut marked: Vec<usize> =
            self.groups.keys().copied().filter(|&g| self.is_marked(g) && !self.is_shown(g)).collect();
        marked.sort_by_key(|&g| self.groups[&g].latest);
        common.extend(
            marked.iter().map(|&g| CommonPrompt::Marked { prompt: prompts[self.groups[&g].latest].clone() }),
        );
        MyPrompts { prompts, common }
    }
}

/// The group of every wording. Each joins the most similar group it is similar enough to the first
/// wording of, or starts one, so a chain of small changes never joins sentences that are not alike.
/// The `chosen` wordings, those the user decided about, are taken first, so they start the groups
/// their decisions settle and no wording sent more often takes their place; between groups as
/// similar, a wording joins one with a decision. Otherwise wordings are taken in [`rank`] order.
/// Candidates come from a prefix filter: two sets that share [`SIMILARITY`] of their pairs share
/// one of their rarest pairs, so only those are compared.
fn group(wordings: &[Wording], chosen: &[bool]) -> Vec<usize> {
    let pairs: Vec<Vec<u64>> = wordings
        .iter()
        .map(|wording| {
            if wording.chars.len() < SIMILAR_FROM {
                return Vec::new();
            }
            let mut pairs: Vec<u64> =
                wording.chars.windows(2).map(|w| (u64::from(w[0]) << 32) | u64::from(w[1])).collect();
            pairs.sort_unstable();
            pairs.dedup();
            pairs
        })
        .collect();
    let mut frequency: HashMap<u64, u32> = HashMap::new();
    for pair in pairs.iter().flatten() {
        *frequency.entry(*pair).or_default() += 1;
    }
    let prefix = |set: &[u64]| -> Vec<u64> {
        let mut rarest = set.to_vec();
        rarest.sort_by_key(|pair| (frequency[pair], *pair));
        let keep = set.len() - (SIMILARITY * set.len() as f64).ceil() as usize + 1;
        rarest.truncate(keep);
        rarest
    };
    let mut order: Vec<usize> = (0..wordings.len()).collect();
    order.sort_by_key(|&w| (!chosen[w], rank(&wordings[w])));
    let mut position = vec![0; wordings.len()];
    for (at, &w) in order.iter().enumerate() {
        position[w] = at;
    }
    let mut group: Vec<usize> = (0..wordings.len()).collect();
    let mut index: HashMap<u64, Vec<usize>> = HashMap::new();
    for w in order {
        if pairs[w].is_empty() {
            continue;
        }
        let prefix = prefix(&pairs[w]);
        let mut best: Option<(f64, usize)> = None;
        let mut seen = HashSet::new();
        for pair in &prefix {
            for &first in index.get(pair).into_iter().flatten() {
                // Sets of such different sizes cannot share enough of their pairs.
                let (mine, theirs) = (pairs[w].len() as f64, pairs[first].len() as f64);
                if !seen.insert(first) || theirs < SIMILARITY * mine || mine < SIMILARITY * theirs {
                    continue;
                }
                let similarity = jaccard(&pairs[w], &pairs[first]);
                // The most similar first wording wins; between equals, the one taken first, so one
                // with a decision before any other, then the earlier in [`rank`] order.
                let better = |(b, at): (f64, usize)| {
                    (similarity, Reverse(position[first])) > (b, Reverse(position[at]))
                };
                if similarity >= SIMILARITY && best.is_none_or(better) {
                    best = Some((similarity, first));
                }
            }
        }
        match best {
            Some((_, first)) => group[w] = first,
            None => {
                for pair in prefix {
                    index.entry(pair).or_default().push(w);
                }
            }
        }
    }
    group
}

/// Shared pairs over all pairs of two sorted sets.
fn jaccard(a: &[u64], b: &[u64]) -> f64 {
    let (mut i, mut j, mut shared) = (0, 0, 0);
    while i < a.len() && j < b.len() {
        match a[i].cmp(&b[j]) {
            std::cmp::Ordering::Less => i += 1,
            std::cmp::Ordering::Greater => j += 1,
            std::cmp::Ordering::Equal => {
                shared += 1;
                i += 1;
                j += 1;
            }
        }
    }
    f64::from(shared) / (a.len() + b.len() - shared as usize) as f64
}

#[cfg(test)]
mod tests;
