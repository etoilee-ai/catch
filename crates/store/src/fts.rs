//! Search text preparation. CJK has no spaces between words, so it is indexed without a
//! dictionary (PRD NFR-12) in two columns: `pairs` holds CJK runs as overlapping character pairs,
//! which any word of two or more characters matches; `chars` holds every CJK character on its own,
//! for single characters and CJK next to other text. Other text goes to FTS5's unicode61 tokenizer
//! unchanged in both. FTS5 also finds the highlights, on prepared text whose characters remember
//! where they came from in the original (ADR-0001 §9).

use rusqlite::{Connection, params};

use crate::Result;

/// The tokenizer of `prompt_fts` (migrations/index). Highlights must split and fold text as the
/// index does.
pub(crate) const TOKENIZE: &str = "unicode61 remove_diacritics 2";

/// Marks for FTS5's `highlight()`. Prepared text holds no control characters, so they are
/// unambiguous.
const OPEN: char = '\u{1}';
const CLOSE: char = '\u{2}';

fn is_cjk(c: char) -> bool {
    matches!(u32::from(c),
        0x3040..=0x30FF | 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xAC00..=0xD7AF | 0xF900..=0xFAFF | 0x20000..=0x3134F)
}

/// Text prepared for one column and, for each of its characters, the character of the original
/// text it stands for.
pub(crate) struct Prepared {
    pub(crate) text: String,
    origin: Vec<usize>,
}

/// A character of the original text, or `None` between words.
type Piece = Option<(usize, char)>;

/// Rewrites each CJK run of `text` with `tokens` and keeps other words, one space between words.
/// Control characters separate words like whitespace: unicode61 splits at them anyway.
fn prepare(text: &str, tokens: fn(&[(usize, char)], &mut Vec<Piece>)) -> Prepared {
    let mut pieces: Vec<Piece> = Vec::new();
    let mut run: Vec<(usize, char)> = Vec::new();
    for (i, c) in text.chars().enumerate().chain(std::iter::once((usize::MAX, ' '))) {
        if is_cjk(c) {
            run.push((i, c));
            continue;
        }
        if !run.is_empty() {
            pieces.push(None);
            tokens(&run, &mut pieces);
            pieces.push(None);
            run.clear();
        }
        pieces.push((!c.is_whitespace() && !c.is_control()).then_some((i, c)));
    }
    let mut prepared = Prepared { text: String::new(), origin: Vec::new() };
    for word in pieces.split(Option::is_none).filter(|word| !word.is_empty()) {
        if let Some(&last) = prepared.origin.last() {
            prepared.text.push(' ');
            prepared.origin.push(last);
        }
        for &(i, c) in word.iter().flatten() {
            prepared.text.push(c);
            prepared.origin.push(i);
        }
    }
    prepared
}

/// The `pairs` column: overlapping pairs, or the character itself for a run of one.
pub(crate) fn pairs_text(text: &str) -> Prepared {
    prepare(text, |run, out| {
        if let [single] = run {
            out.push(Some(*single));
        }
        for pair in run.windows(2) {
            out.extend(pair.iter().copied().map(Some));
            out.push(None);
        }
    })
}

/// The `chars` column: every CJK character on its own.
pub(crate) fn chars_text(text: &str) -> Prepared {
    prepare(text, |run, out| {
        for c in run {
            out.push(Some(*c));
            out.push(None);
        }
    })
}

/// An FTS5 query matching prompts that contain every whitespace-separated term of `query`.
pub(crate) fn match_expression(query: &str) -> Option<String> {
    let terms = match_terms(query);
    if terms.is_empty() { None } else { Some(terms.join(" AND ")) }
}

/// One FTS5 phrase for each whitespace-separated term of `query`. Terms whose CJK runs are all two
/// characters or longer use the pairs; others use single characters.
pub(crate) fn match_terms(query: &str) -> Vec<String> {
    query
        .split_whitespace()
        .map(|term| {
            let mut runs = term.split(|c: char| !is_cjk(c)).filter(|run| !run.is_empty());
            let (column, prepared) = if runs.all(|run| run.chars().count() >= 2) {
                ("pairs", pairs_text(term))
            } else {
                ("chars", chars_text(term))
            };
            format!("{column} : \"{}\"", prepared.text.replace('"', "\"\""))
        })
        .collect()
}

/// One character as names are compared: lower case, one character for one, so positions in the
/// folded text are positions in the original.
fn fold(c: char) -> char {
    c.to_lowercase().next().unwrap_or(c)
}

/// The whitespace-separated terms of `query`, folded for [`name_highlights`].
pub(crate) fn name_terms(query: &str) -> Vec<String> {
    query.split_whitespace().map(|term| term.chars().map(fold).collect()).collect()
}

/// Where in `name` each of `terms` occurs, ignoring case, merged and in characters; `None` unless
/// every term occurs.
pub(crate) fn name_highlights(name: &str, terms: &[String]) -> Option<Vec<(u32, u32)>> {
    let name: Vec<char> = name.chars().map(fold).collect();
    let mut found: Vec<(usize, usize)> = Vec::new();
    for term in terms {
        let term: Vec<char> = term.chars().collect();
        let at: Vec<usize> = (0..=name.len().saturating_sub(term.len()))
            .filter(|&start| !term.is_empty() && name[start..].starts_with(&term))
            .collect();
        if at.is_empty() {
            return None;
        }
        found.extend(at.into_iter().map(|start| (start, start + term.len())));
    }
    found.sort_unstable();
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for (start, end) in found {
        match merged.last_mut() {
            Some(last) if start <= last.1 => last.1 = last.1.max(end),
            _ => merged.push((start, end)),
        }
    }
    let at = |i: usize| u32::try_from(i).unwrap_or(u32::MAX);
    Some(merged.into_iter().map(|(start, end)| (at(start), at(end))).collect())
}

/// A one-line excerpt of a prompt and the matched ranges in it, in characters.
pub(crate) type Excerpt = (String, Vec<(u32, u32)>);

/// Up to this many characters of a prompt are shown around the first match.
const SNIPPET_CHARS: usize = 120;
const CONTEXT_BEFORE: usize = 30;

/// For each of `texts`, the excerpt around its first match of `expression`. FTS5 finds the matches: the texts go, prepared as for the index,
/// into a temporary table with the index's tokenizer, so a highlight is exactly what the search
/// matched.
pub(crate) fn excerpts(conn: &Connection, texts: &[&str], expression: &str) -> Result<Vec<Excerpt>> {
    prompt_excerpts(conn, texts, expression, ExcerptLayout::Line)
}

#[derive(Clone, Copy)]
pub(crate) enum ExcerptLayout {
    Line,
    Card,
}

pub(crate) fn prompt_excerpts(
    conn: &Connection,
    texts: &[&str],
    expression: &str,
    layout: ExcerptLayout,
) -> Result<Vec<Excerpt>> {
    conn.execute_batch(&format!(
        "CREATE VIRTUAL TABLE IF NOT EXISTS temp.search_hit USING fts5 (pairs, chars, tokenize = '{TOKENIZE}');
         DELETE FROM temp.search_hit;"
    ))?;
    let prepared: Vec<[Prepared; 2]> =
        texts.iter().map(|text| [pairs_text(text), chars_text(text)]).collect();
    let mut insert = conn.prepare("INSERT INTO temp.search_hit (rowid, pairs, chars) VALUES (?1, ?2, ?3)")?;
    for (row, [pairs, chars]) in (0_i64..).zip(&prepared) {
        insert.execute(params![row, pairs.text, chars.text])?;
    }
    let mut matches = vec![Vec::new(); texts.len()];
    let mut stmt = conn.prepare(
        "SELECT rowid, highlight(search_hit, 0, char(1), char(2)), highlight(search_hit, 1, char(1), char(2))
         FROM temp.search_hit WHERE search_hit MATCH ?1",
    )?;
    let mut rows = stmt.query([expression])?;
    while let Some(row) = rows.next()? {
        let Some(index) = usize::try_from(row.get::<_, i64>(0)?).ok().filter(|&i| i < texts.len()) else {
            continue;
        };
        for (column, prepared) in prepared[index].iter().enumerate() {
            matches[index].extend(marked_ranges(&row.get::<_, String>(column + 1)?, prepared));
        }
    }
    Ok(texts.iter().zip(matches).map(|(text, found)| excerpt(text, found, layout)).collect())
}

/// Map marks on persisted prepared columns back to an excerpt of the original body.
pub(crate) fn marked_excerpt(text: &str, pairs: &str, chars: &str) -> Excerpt {
    let mut found = marked_ranges(pairs, &pairs_text(text));
    found.extend(marked_ranges(chars, &chars_text(text)));
    excerpt(text, found, ExcerptLayout::Line)
}

/// The ranges FTS5 marked in `marked` (`prepared.text` with marks), in characters of the original.
fn marked_ranges(marked: &str, prepared: &Prepared) -> Vec<(usize, usize)> {
    let mut ranges = Vec::new();
    let (mut at, mut start) = (0, 0);
    for c in marked.chars() {
        match c {
            OPEN => start = at,
            CLOSE if at > start => ranges.push((prepared.origin[start], prepared.origin[at - 1] + 1)),
            CLOSE => {}
            _ => at += 1,
        }
    }
    ranges
}

/// The excerpt of `text` around the first of `found`, with overlapping ranges merged.
fn excerpt(text: &str, mut found: Vec<(usize, usize)>, layout: ExcerptLayout) -> Excerpt {
    let chars: Vec<char> = text.chars().map(|c| if c.is_whitespace() { ' ' } else { c }).collect();
    found.sort_unstable();
    let mut matches: Vec<(usize, usize)> = Vec::new();
    for (start, end) in found {
        match matches.last_mut() {
            Some(last) if start <= last.1 => last.1 = last.1.max(end),
            _ => matches.push((start, end)),
        }
    }
    let first = matches.first().map_or(0, |m| m.0);
    let start = first.saturating_sub(CONTEXT_BEFORE);
    // A wrapping card can use spare space at the end for earlier context.
    let start = match layout {
        ExcerptLayout::Line => start,
        ExcerptLayout::Card => start.min(chars.len().saturating_sub(SNIPPET_CHARS)),
    };
    let end = (start + SNIPPET_CHARS).min(chars.len());
    let prefix = if start > 0 { "…" } else { "" };
    let suffix = if end < chars.len() { "…" } else { "" };
    let offset = prefix.chars().count();
    let snippet = format!("{prefix}{}{suffix}", chars[start..end].iter().collect::<String>());
    let ranges = matches
        .into_iter()
        .filter(|&(s, e)| s >= start && e <= end)
        .map(|(s, e)| {
            let shift = |i: usize| u32::try_from(i - start + offset).unwrap_or(u32::MAX);
            (shift(s), shift(e))
        })
        .collect();
    (snippet, ranges)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn highlight(text: &str, query: &str) -> Excerpt {
        let conn = Connection::open_in_memory().expect("an in-memory database opens");
        let expression = match_expression(query).expect("the query has terms");
        excerpts(&conn, &[text], &expression).expect("highlights are found").remove(0)
    }

    #[test]
    fn cjk_is_indexed_as_pairs_and_as_single_characters() {
        assert_eq!(pairs_text("修复登录页 bug").text, "修复 复登 登录 录页 bug");
        assert_eq!(chars_text("修复 bug上线").text, "修 复 bug 上 线");
        assert_eq!(pairs_text("改a").text, "改 a");
        assert_eq!(
            match_expression("登录 Safari"),
            Some("pairs : \"登录\" AND pairs : \"Safari\"".to_owned())
        );
        assert_eq!(match_expression("改"), Some("chars : \"改\"".to_owned()));
        assert_eq!(match_expression("Safari上"), Some("chars : \"Safari 上\"".to_owned()));
        assert_eq!(match_expression("  "), None);
    }

    #[test]
    fn names_match_every_term_ignoring_case_where_it_occurs() {
        let terms = |query: &str| name_terms(query);
        assert_eq!(name_highlights("Q3 销售报告.md", &terms("报告 q3")), Some(vec![(0, 2), (5, 7)]));
        assert_eq!(name_highlights("Report-report.MD", &terms("REPORT")), Some(vec![(0, 6), (7, 13)]));
        assert_eq!(name_highlights("Отчёт.md", &terms("отчёт")), Some(vec![(0, 5)]));
        assert_eq!(name_highlights("report.md", &terms("report pdf")), None);
        assert_eq!(name_highlights("\u{212a}pi.md", &terms("KPI")), Some(vec![(0, 3)]), "Kelvin sign");
    }

    #[test]
    fn highlights_are_found_on_the_original_text() {
        let (snippet, ranges) = highlight("请修复登录页\n在 Safari 上的白屏", "登录 safari");
        assert_eq!(snippet, "请修复登录页 在 Safari 上的白屏");
        assert_eq!(ranges, [(3, 5), (9, 15)]);
    }

    #[test]
    fn highlights_are_what_the_index_matches() {
        // A word inside another word is not a match; the standalone one is.
        let text = format!("debug {} bug", "x ".repeat(80));
        let (snippet, ranges) = highlight(&text, "bug");
        assert!(snippet.ends_with(" bug"), "{snippet}");
        assert_eq!(ranges.len(), 1);
        assert_eq!(highlight("在 Safari 上白屏", "Safari上").1, [(2, 10)]);
        // The index folds case and Latin diacritics, not kana voicing.
        assert_eq!(highlight("Café au lait", "cafe").1, [(0, 4)]);
        assert_eq!(highlight("がか", "か").1, [(1, 2)]);
        assert_eq!(highlight("哈哈哈", "哈哈").1, [(0, 3)]);
        // Control characters in a prompt do not confuse the marks.
        assert_eq!(highlight("a\u{1}bug\u{2}", "bug").1, [(2, 5)]);
    }

    #[test]
    fn highlights_use_the_index_tokenizer() {
        let migration = include_str!("../migrations/index/20261120000000_init.sql");
        assert!(migration.contains(&format!("tokenize = '{TOKENIZE}'")));
    }
}
