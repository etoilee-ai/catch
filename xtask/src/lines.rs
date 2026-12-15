//! Hard limit on source file length. Exceptions are listed with their current length and may only
//! shrink or disappear; against `--base` no entry may be added or grown.

use std::collections::BTreeMap;

use serde::Deserialize;

use crate::{Ctx, process};

pub const LIMIT: usize = 500;
const EXCEPTIONS: &str = "xtask/line-limit-exceptions.toml";
const EXTENSIONS: &[&str] = &[".rs", ".ts", ".tsx", ".css"];
/// Generated code and recorded data, not code people write: these top-level directories, and
/// insta snapshot directories anywhere.
const SKIPPED_ROOTS: &[&str] = &["packages/bindings/", "fixtures/"];
const SKIPPED_DIR: &str = "snapshots";

#[derive(Debug, Default, Deserialize)]
struct Exceptions {
    #[serde(default)]
    files: BTreeMap<String, usize>,
}

pub fn check(ctx: &Ctx) -> Result<(), String> {
    let exceptions = parse(&std::fs::read_to_string(ctx.root.join(EXCEPTIONS)).unwrap_or_default())?;
    let mut lengths = BTreeMap::new();
    for path in process::repo_files(&ctx.root)? {
        if !EXTENSIONS.iter().any(|ext| path.ends_with(ext)) || skipped(&path) {
            continue;
        }
        if let Ok(text) = std::fs::read_to_string(ctx.root.join(&path)) {
            lengths.insert(path, text.lines().count());
        }
    }
    let base = match &ctx.base {
        Some(git_ref) => Some(parse(&process::file_at(&ctx.root, git_ref, EXCEPTIONS)?.unwrap_or_default())?),
        None => None,
    };
    let problems = evaluate(&lengths, &exceptions, base.as_ref());
    if problems.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "{}\nFiles stay under {LIMIT} lines: split by responsibility (docs/ARCHITECTURE.md#file-length).",
            problems.join("\n")
        ))
    }
}

fn skipped(path: &str) -> bool {
    SKIPPED_ROOTS.iter().any(|root| path.starts_with(root)) || path.split('/').any(|part| part == SKIPPED_DIR)
}

fn parse(text: &str) -> Result<Exceptions, String> {
    toml::from_str(text).map_err(|err| format!("{EXCEPTIONS}: {err}"))
}

fn evaluate(
    lengths: &BTreeMap<String, usize>,
    exceptions: &Exceptions,
    base: Option<&Exceptions>,
) -> Vec<String> {
    let mut problems = Vec::new();
    for (path, &lines) in lengths {
        match exceptions.files.get(path) {
            None if lines > LIMIT => problems.push(format!("{path}: {lines} lines (limit {LIMIT})")),
            Some(&allowed) if lines > allowed => {
                problems.push(format!("{path}: {lines} lines, more than its exception of {allowed}"));
            }
            Some(&allowed) if lines < allowed || lines <= LIMIT => problems.push(format!(
                "{path}: now {lines} lines; lower its entry in {EXCEPTIONS} (remove it at {LIMIT} or below)"
            )),
            _ => {}
        }
    }
    for path in exceptions.files.keys().filter(|path| !lengths.contains_key(*path)) {
        problems.push(format!("{path} no longer exists; remove it from {EXCEPTIONS}"));
    }
    if let Some(base) = base {
        for (path, &allowed) in &exceptions.files {
            match base.files.get(path) {
                None => problems.push(format!("{path}: exceptions cannot be added; split the file instead")),
                Some(&before) if allowed > before => {
                    problems.push(format!(
                        "{path}: exception raised from {before} to {allowed}; it may only shrink"
                    ));
                }
                Some(_) => {}
            }
        }
    }
    problems
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(entries: &[(&str, usize)]) -> BTreeMap<String, usize> {
        entries.iter().map(|(path, n)| ((*path).to_owned(), *n)).collect()
    }

    #[test]
    fn long_files_need_an_exact_exception() {
        let lengths = map(&[("a.rs", LIMIT + 1), ("b.rs", 900), ("c.rs", 700), ("d.rs", 10)]);
        let exceptions = Exceptions { files: map(&[("b.rs", 900), ("c.rs", 800), ("d.rs", 600)]) };
        let problems = evaluate(&lengths, &exceptions, None);
        assert_eq!(problems.len(), 3, "{problems:#?}");
        assert!(problems[0].starts_with("a.rs: 501 lines"));
        assert!(problems[1].starts_with("c.rs: now 700 lines"));
        assert!(problems[2].starts_with("d.rs: now 10 lines"));
    }

    #[test]
    fn only_generated_and_recorded_directories_are_skipped() {
        assert!(skipped("fixtures/claude-code/x.rs"));
        assert!(skipped("crates/store/tests/snapshots/a.rs"));
        assert!(!skipped("crates/source/src/test_fixtures/mod.rs"));
        assert!(!skipped("apps/desktop/packages/bindings/x.ts"));
    }

    #[test]
    fn exceptions_only_shrink_against_the_base() {
        let lengths = map(&[("b.rs", 900), ("e.rs", 600)]);
        let exceptions = Exceptions { files: map(&[("b.rs", 900), ("e.rs", 600)]) };
        let base = Exceptions { files: map(&[("b.rs", 850)]) };
        let problems = evaluate(&lengths, &exceptions, Some(&base));
        assert_eq!(problems.len(), 2, "{problems:#?}");
        assert!(problems[0].contains("raised from 850 to 900"));
        assert!(problems[1].contains("e.rs: exceptions cannot be added"));
    }
}
