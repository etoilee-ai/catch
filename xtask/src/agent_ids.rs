//! An agent's id is written only where that agent's facts live: its adapter crate, the registry and
//! its fixtures (docs/ARCHITECTURE.md#agent-facts). Other code reads what it needs from the adapter
//! (`SourceAdapter::setup`, `listAgents`, `chatCapabilities`), so supporting an agent, or building
//! without one, changes nothing else. Tests may name agents; so may the few files in `ALLOWED`.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use crate::{process, rust_literals};

const ADAPTERS: &str = "crates/adapters";
/// Where agents' own facts live.
const OWNERS: &[&str] = &["crates/adapters/", "crates/registry/", "fixtures/"];
const EXTENSIONS: &[&str] = &[".rs", ".ts", ".tsx", ".sql", ".css", ".json"];
/// The declaration each adapter's `lib.rs` makes, from which the ids are read.
const DECLARATION: &str = "pub const AGENT_ID: &str = \"";

/// Files, or directories ending in `/`, outside the owners that name agents, each with its reason.
/// An entry whose files no longer name an agent fails the check, so the list only shrinks to what
/// is needed.
const ALLOWED: &[(&str, &str)] = &[
    (
        "crates/store/migrations/index/20261124150000_question_replies.sql",
        "a released migration never changes; it repaired records only Codex writes",
    ),
    (
        "crates/store/migrations/index/20261125000000_system_reminder_prompts.sql",
        "a released migration never changes; it repaired records only Claude Code writes",
    ),
    (
        "scripts/bundle-agents.ts",
        "packaging: downloads, verifies and bundles each agent's pinned ACP adapter",
    ),
    ("scripts/agent-format/", "records real sessions with each agent's own CLI to catch format drift"),
    ("scripts/release-smoke/", "release smoke tests feed each agent's fixtures to the built app"),
    ("scripts/retrieval-eval/", "lays downloaded real sessions out where each agent keeps them"),
    ("xtask/src/scale.rs", "the synthetic corpus is written in each agent's own session format"),
    ("apps/desktop/ui/src/shared/theme.css", "agent colors owned by the design tokens for dark appearance"),
    (
        "apps/desktop/ui/src/shared/theme-light.css",
        "agent colors owned by the design tokens for light appearance",
    ),
    ("apps/desktop/ui/src/shared/marks.css", "maps adapter ids to the design's stable agent colors"),
];

pub fn check(root: &Path) -> Result<(), String> {
    let ids = agent_ids(root)?;
    let mut files = BTreeMap::new();
    for path in process::repo_files(root)? {
        if EXTENSIONS.iter().any(|ext| path.ends_with(ext))
            && !OWNERS.iter().any(|owner| path.starts_with(owner))
            && let Ok(text) = std::fs::read_to_string(root.join(&path))
        {
            files.insert(path, text);
        }
    }
    let problems = evaluate(&ids, &files, ALLOWED);
    if problems.is_empty() {
        return Ok(());
    }
    Err(format!(
        "{}\nAn agent's id and facts belong to its adapter (docs/ARCHITECTURE.md#agent-facts): read them from \
         `SourceAdapter::setup`, or in the UI from listAgents and chatCapabilities. A file that must name \
         agents, such as packaging or a released migration, goes into ALLOWED in xtask/src/agent_ids.rs \
         with its reason.",
        problems.join("\n")
    ))
}

/// Every adapter's id, as its `lib.rs` declares it.
fn agent_ids(root: &Path) -> Result<Vec<String>, String> {
    let entries = std::fs::read_dir(root.join(ADAPTERS)).map_err(|error| format!("{ADAPTERS}: {error}"))?;
    let mut ids = Vec::new();
    for entry in entries.flatten().filter(|entry| entry.path().join("Cargo.toml").is_file()) {
        let lib = entry.path().join("src/lib.rs");
        let text = std::fs::read_to_string(&lib).map_err(|error| format!("{}: {error}", lib.display()))?;
        ids.push(
            declared_id(&text).ok_or_else(|| {
                format!("{}: declare the agent's id as `{DECLARATION}<id>\";`", lib.display())
            })?,
        );
    }
    ids.sort();
    Ok(ids)
}

fn declared_id(lib: &str) -> Option<String> {
    lib.lines().find_map(|line| line.strip_prefix(DECLARATION)?.strip_suffix("\";")).map(str::to_owned)
}

fn evaluate(ids: &[String], files: &BTreeMap<String, String>, allowed: &[(&str, &str)]) -> Vec<String> {
    let mut problems = Vec::new();
    let mut rust = BTreeMap::new();
    for (path, text) in files.iter().filter(|(path, _)| path.ends_with(".rs")) {
        match rust_literals::read(path, text) {
            Ok(file) => _ = rust.insert(path, file),
            Err(error) => problems.push(error),
        }
    }
    let tests: Vec<&String> = rust.values().flat_map(|file| &file.test_modules).collect();
    let mut used = BTreeSet::new();
    for (path, text) in files {
        if is_test_path(path) || tests.iter().any(|test| rust_literals::in_module(test, path)) {
            continue;
        }
        let found = match rust.get(path) {
            Some(file) => rust_ids(ids, &file.literals),
            None if path.ends_with(".rs") => continue,
            None => named_ids(ids, text, path),
        };
        if found.is_empty() {
            continue;
        }
        if let Some((entry, _)) = allowed.iter().find(|(entry, _)| path.starts_with(entry)) {
            used.insert(*entry);
            continue;
        }
        problems.extend(found.into_iter().map(|(line, id)| format!("{path}:{line}: names the agent `{id}`")));
    }
    for (entry, _) in allowed.iter().filter(|(entry, _)| !used.contains(entry)) {
        problems.push(format!(
            "{entry} no longer names an agent; remove it from ALLOWED in xtask/src/agent_ids.rs"
        ));
    }
    problems
}

/// Integration tests, browser tests and test files, by the names the repository gives them.
fn is_test_path(path: &str) -> bool {
    path.split('/').any(|part| matches!(part, "tests" | "e2e-engine" | "benches"))
        || [".test.ts", ".test.tsx", ".spec.ts"].iter().any(|suffix| path.ends_with(suffix))
        || path.ends_with("/tests.rs")
        || path.ends_with("_tests.rs")
}

/// Production Rust literals that are an id, or that quote one (JSON written in a string).
fn rust_ids(ids: &[String], literals: &[rust_literals::Literal]) -> Vec<(usize, String)> {
    let mut found = Vec::new();
    for rust_literals::Literal { line, value, .. } in literals {
        for id in ids.iter().filter(|id| *value == **id || value.contains(&format!("\"{id}\""))) {
            found.push((*line, id.clone()));
        }
    }
    found
}

/// Quoted ids, plus CSS selector names and custom properties that contain an id.
fn named_ids(ids: &[String], text: &str, path: &str) -> Vec<(usize, String)> {
    let css = path.ends_with(".css");
    let typescript = path.ends_with(".ts") || path.ends_with(".tsx");
    let mut found = Vec::new();
    let mut comments = CssComments::default();
    for (line, number) in text.lines().zip(1..) {
        let stylesheet_line;
        let line = if css {
            stylesheet_line = comments.without_comments(line);
            &stylesheet_line
        } else {
            let trimmed = line.trim_start();
            if ["//", "/*", "*", "--"].iter().any(|comment| trimmed.starts_with(comment)) {
                continue;
            }
            line
        };
        for id in ids {
            let quoted = ['"', '\'', '`'].iter().any(|quote| line.contains(&format!("{quote}{id}{quote}")));
            if quoted || (css && css_names_id(line, id)) || (typescript && inline_css_names_id(line, id)) {
                found.push((number, id.clone()));
            }
        }
    }
    found
}

fn inline_css_names_id(line: &str, id: &str) -> bool {
    // CSS custom properties are used both directly as keys and inside var() strings.
    if line.split("--").skip(1).any(|token| {
        token
            .split(|ch: char| !(ch.is_ascii_alphanumeric() || ch == '-' || ch == '_'))
            .next()
            .is_some_and(|name| css_names_id(name, id))
    }) {
        return true;
    }
    ["className=", "querySelector(", "querySelectorAll(", ".matches(", ".closest("]
        .iter()
        .filter_map(|selector| line.split_once(selector).map(|(_, text)| text))
        .any(|text| css_names_id(text, id))
}

#[derive(Default)]
struct CssComments {
    block: bool,
    quote: Option<char>,
}

impl CssComments {
    fn without_comments(&mut self, line: &str) -> String {
        let mut result = String::with_capacity(line.len());
        let mut chars = line.chars().peekable();
        while let Some(ch) = chars.next() {
            if self.block {
                if ch == '*' && chars.next_if_eq(&'/').is_some() {
                    self.block = false;
                }
            } else if let Some(quote) = self.quote {
                result.push(ch);
                if ch == '\\' {
                    result.extend(chars.next());
                } else if ch == quote {
                    self.quote = None;
                }
            } else if ch == '/' && chars.next_if_eq(&'*').is_some() {
                result.push(' ');
                self.block = true;
            } else {
                if matches!(ch, '\'' | '"') {
                    self.quote = Some(ch);
                }
                result.push(ch);
            }
        }
        result
    }
}

/// A full selector or token segment can name an agent even without quotes.
fn css_names_id(line: &str, id: &str) -> bool {
    let is_name = |ch: char| ch.is_ascii_alphanumeric() || ch == '_';
    let mut previous = None;
    line.char_indices().any(|(start, ch)| {
        let found = !previous.is_some_and(is_name)
            && line[start..].strip_prefix(id).is_some_and(|rest| !rest.starts_with(is_name));
        previous = Some(ch);
        found
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn css_and_json_name_agents_even_without_a_rust_or_typescript_literal() {
        let css = "/* .agent-b */ *.agent-agent-a { color: var(--color-agent-b); }";
        assert_eq!(named_ids(&ids(), css, "style.css"), vec![(1, "agent-a".into()), (1, "agent-b".into())]);
        assert!(named_ids(&ids(), ".agent-ber {}", "style.css").is_empty());
        assert_eq!(named_ids(&ids(), r#"{"agent":"agent-b"}"#, "config.json"), vec![(1, "agent-b".into())]);
    }

    #[test]
    fn typescript_styles_cannot_hide_agent_specific_tokens() {
        let styles = r#"color: "var(--color-agent-a)", className="accent-agent-b""#;
        assert_eq!(named_ids(&ids(), styles, "View.tsx"), [(1, "agent-a".into()), (1, "agent-b".into())]);
        assert!(named_ids(&ids(), r#"const file = "sample-agent-a.json";"#, "View.tsx").is_empty());
        assert!(
            named_ids(
                &ids(),
                "/*
*.agent-a {}
*/
",
                "style.css"
            )
            .is_empty()
        );
    }

    fn ids() -> Vec<String> {
        vec!["agent-a".to_owned(), "agent-b".to_owned()]
    }

    fn files(entries: &[(&str, &str)]) -> BTreeMap<String, String> {
        entries.iter().map(|(path, text)| ((*path).to_owned(), (*text).to_owned())).collect()
    }

    #[test]
    fn production_code_that_names_an_agent_fails_with_its_line() {
        let files = files(&[
            ("crates/chat/src/lib.rs", "fn agents() {\n    [\"agent-a\", \"agent-b\"];\n}\n"),
            ("apps/desktop/ui/src/Handoff.tsx", "const target = agent === 'agent-b' ? 1 : 2;\n"),
            ("crates/store/migrations/index/1_x.sql", "UPDATE m SET x = 1 WHERE agent = 'agent-a';\n"),
        ]);
        assert_eq!(
            evaluate(&ids(), &files, &[]),
            [
                "apps/desktop/ui/src/Handoff.tsx:1: names the agent `agent-b`",
                "crates/chat/src/lib.rs:2: names the agent `agent-a`",
                "crates/chat/src/lib.rs:2: names the agent `agent-b`",
                "crates/store/migrations/index/1_x.sql:1: names the agent `agent-a`",
            ]
        );
    }

    #[test]
    fn tests_comments_and_longer_names_are_not_agent_ids() {
        let lib = "mod launch;\n#[cfg(test)]\nmod test_support;\n#[cfg(test)]\n#[path = \"schema/old_tests.rs\"]\nmod old;\n\
                   /// Such as `agent-a`.\nconst BIN: &str = \"agent-a-acp\";\n\
                   #[cfg(test)]\n#[expect(dead_code)]\nfn helper() {\n    let _ = \"agent-a\";\n}\n\
                   #[cfg(test)]\nmod tests {\n    #[test]\n    fn t() {\n        \"agent-b\";\n    }\n}\n\
                   #[cfg(test)] pub(crate) mod same_line;\n#[cfg(test)]\n#[expect(\n    dead_code,\n)]\nmod spread;\n";
        let files = files(&[
            ("crates/chat/src/lib.rs", lib),
            ("crates/chat/src/test_support.rs", "const A: &str = \"agent-a\";\n"),
            ("crates/chat/src/same_line.rs", "const A: &str = \"agent-a\";\n"),
            ("crates/chat/src/spread.rs", "const A: &str = \"agent-a\";\n"),
            ("crates/chat/src/schema/old_tests.rs", "const A: &str = \"agent-a\";\n"),
            ("crates/chat/src/tests/occupied.rs", "const A: &str = \"agent-a\";\n"),
            ("crates/chat/src/launch.rs", "#[cfg(test)]\nmod tests;\n"),
            ("crates/chat/src/launch/tests.rs", "const A: &str = \"agent-a\";\n"),
            ("apps/desktop/ui/tests/Handoff.test.tsx", "render('agent-b');\n"),
            ("apps/desktop/ui/e2e/chat.spec.ts", "goto(`agent-b`);\n"),
        ]);
        assert_eq!(evaluate(&ids(), &files, &[]), Vec::<String>::new());
    }

    #[test]
    fn rust_test_code_is_left_out_whatever_its_shape_and_macros_are_read() {
        let files = files(&[
            ("crates/a/src/inner.rs", "mod probes {\n    #![cfg(test)]\n}\nconst BIN: &str = \"agent-a\";\n"),
            (
                "crates/a/src/comment.rs",
                "#[cfg(test)] // for tests\n\n// helper\nfn f<\n    A,\n>() {\n    \"agent-b\";\n}\n",
            ),
            (
                "crates/a/src/clause.rs",
                "#[cfg(test)]\nfn n<T>() -> &'static str\nwhere\n    T: Sized,\n{\n    \"agent-a\"\n}\n",
            ),
            (
                "crates/a/src/macros.rs",
                "fn f() {\n    println!(\"{}\", \"agent-a\");\n    let _ = format!(\"{}\", \"agent-b\");\n}\n",
            ),
        ]);
        assert_eq!(
            evaluate(&ids(), &files, &[]),
            [
                "crates/a/src/inner.rs:4: names the agent `agent-a`",
                "crates/a/src/macros.rs:2: names the agent `agent-a`",
                "crates/a/src/macros.rs:3: names the agent `agent-b`",
            ]
        );
    }

    #[test]
    fn allowed_files_may_name_agents_until_they_no_longer_do() {
        let files = files(&[("scripts/bundle.ts", "const source = \"agent-a\";\n")]);
        let allowed = [("scripts/bundle.ts", "packaging"), ("scripts/gone/", "no longer needed")];
        assert_eq!(
            evaluate(&ids(), &files, &allowed),
            ["scripts/gone/ no longer names an agent; remove it from ALLOWED in xtask/src/agent_ids.rs"]
        );
    }

    #[test]
    fn the_ids_come_from_each_adapters_declaration() {
        assert_eq!(
            declared_id("use x;\npub const AGENT_ID: &str = \"agent-a\";\n").as_deref(),
            Some("agent-a")
        );
        assert_eq!(declared_id("pub const ID: &str = \"agent-a\";\n"), None);
    }
}
