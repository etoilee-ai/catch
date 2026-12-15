//! Keeps agent guidance readable by both Claude Code and Codex, and short.
//!
//! Codex reads `AGENTS.md`; Claude Code loads `CLAUDE.md` (including those in subdirectories when it
//! works there). Each directory therefore pairs an `AGENTS.md` with a one-line `CLAUDE.md` that
//! imports it. Guidance an agent loads for a file is every `AGENTS.md` from the root down to that
//! file's directory, so the size of that chain is limited.

use std::collections::BTreeSet;
use std::path::Path;

use crate::process;

pub const CLAUDE_IMPORT: &str = "@AGENTS.md\n";
pub const ROOT_MAX_LINES: usize = 150;
pub const CHAIN_MAX_BYTES: usize = 24 * 1024;

pub fn check(root: &Path) -> Result<(), String> {
    let files: BTreeSet<String> =
        process::repo_files(root)?.into_iter().filter(|path| root.join(path).is_file()).collect();
    let read = |path: &str| std::fs::read_to_string(root.join(path)).map_err(|err| format!("{path}: {err}"));
    let mut agents = Vec::new();
    for path in files.iter().filter(|p| is_named(p, "AGENTS.md")) {
        agents.push((path.clone(), read(path)?));
    }
    let mut claude = Vec::new();
    for path in files.iter().filter(|p| is_named(p, "CLAUDE.md")) {
        claude.push((path.clone(), read(path)?));
    }
    let problems = evaluate(&agents, &claude);
    if problems.is_empty() {
        Ok(())
    } else {
        Err(format!("{}\nSee AGENTS.md#guidance.", problems.join("\n")))
    }
}

fn is_named(path: &str, name: &str) -> bool {
    path == name || path.ends_with(&format!("/{name}"))
}

fn dir_of(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(dir, _)| dir)
}

/// `agents` and `claude` hold (path, content) pairs relative to the repository root.
fn evaluate(agents: &[(String, String)], claude: &[(String, String)]) -> Vec<String> {
    let mut problems = Vec::new();
    let agent_dirs: BTreeSet<&str> = agents.iter().map(|(path, _)| dir_of(path)).collect();
    let claude_dirs: BTreeSet<&str> = claude.iter().map(|(path, _)| dir_of(path)).collect();
    if !agent_dirs.contains("") {
        problems.push("the repository root has no AGENTS.md".to_owned());
    }
    for dir in agent_dirs.difference(&claude_dirs) {
        problems.push(format!("{}: add a CLAUDE.md containing only `@AGENTS.md`", show(dir)));
    }
    for dir in claude_dirs.difference(&agent_dirs) {
        problems.push(format!("{}: CLAUDE.md without AGENTS.md; write the rules in AGENTS.md", show(dir)));
    }
    for (path, content) in claude {
        if content != CLAUDE_IMPORT {
            problems.push(format!("{path}: must contain exactly `@AGENTS.md`; rules belong in AGENTS.md"));
        }
    }
    for (path, content) in agents {
        if path == "AGENTS.md" && content.lines().count() > ROOT_MAX_LINES {
            problems.push(format!("AGENTS.md: {} lines (limit {ROOT_MAX_LINES})", content.lines().count()));
        }
        let chain: usize = agents
            .iter()
            .filter(|(other, _)| is_ancestor_dir(dir_of(other), dir_of(path)))
            .map(|(_, text)| text.len())
            .sum();
        if chain > CHAIN_MAX_BYTES {
            problems.push(format!(
                "{path}: AGENTS.md files from the root to here total {chain} bytes (limit {CHAIN_MAX_BYTES})"
            ));
        }
    }
    problems
}

fn is_ancestor_dir(ancestor: &str, dir: &str) -> bool {
    ancestor.is_empty() || dir == ancestor || dir.starts_with(&format!("{ancestor}/"))
}

fn show(dir: &str) -> &str {
    if dir.is_empty() { "<root>" } else { dir }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn files(entries: &[(&str, &str)]) -> Vec<(String, String)> {
        entries.iter().map(|(p, c)| ((*p).to_owned(), (*c).to_owned())).collect()
    }

    #[test]
    fn every_agents_md_has_a_one_line_claude_md() {
        let agents = files(&[("AGENTS.md", "rules\n"), ("crates/store/AGENTS.md", "local\n")]);
        let claude = files(&[("CLAUDE.md", CLAUDE_IMPORT), ("apps/CLAUDE.md", "real rules here\n")]);
        let problems = evaluate(&agents, &claude);
        assert_eq!(
            problems,
            [
                "crates/store: add a CLAUDE.md containing only `@AGENTS.md`",
                "apps: CLAUDE.md without AGENTS.md; write the rules in AGENTS.md",
                "apps/CLAUDE.md: must contain exactly `@AGENTS.md`; rules belong in AGENTS.md",
            ]
        );
    }

    #[test]
    fn limits_root_length_and_chain_size() {
        let long_root = "x\n".repeat(ROOT_MAX_LINES + 1);
        let big = "y".repeat(CHAIN_MAX_BYTES);
        let agents =
            files(&[("AGENTS.md", &long_root), ("crates/AGENTS.md", &big), ("apps/AGENTS.md", "z\n")]);
        let claude = files(&[
            ("CLAUDE.md", CLAUDE_IMPORT),
            ("crates/CLAUDE.md", CLAUDE_IMPORT),
            ("apps/CLAUDE.md", CLAUDE_IMPORT),
        ]);
        let problems = evaluate(&agents, &claude);
        assert_eq!(problems.len(), 2, "{problems:#?}");
        assert!(problems[0].starts_with("AGENTS.md: 151 lines"));
        assert!(problems[1].starts_with("crates/AGENTS.md: AGENTS.md files from the root to here total"));
    }
}
