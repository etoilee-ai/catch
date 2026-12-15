//! The frozen CLI evaluation fixture must keep exercising supported commands.

use catch_domain::BuildChannel;
use clap::Parser;

use crate::Cli;

/// What an agent fills in for each placeholder the Skill's commands hold.
const SAMPLES: &[(&str, &str)] = &[
    ("<first>-<last>", "80-95"),
    ("<path>", "src/main.rs"),
    ("<agent>", "codex"),
    ("<session_id>", "example-session"),
    ("<message>", "4"),
    ("<words>", "deploy"),
];

fn skill() -> (&'static str, String) {
    let command = BuildChannel::current().command();
    (
        command,
        include_str!("../../../scripts/retrieval-eval/cli-skill.md")
            .replace("{{command}}", command)
            .replace("{{path}}", "/Applications/Catch Dev.app/Contents/Resources/bin/catch-dev"),
    )
}

/// Every command line in the Skill's code blocks and inline code that starts with `command`.
fn commands(text: &str, command: &str) -> Vec<String> {
    let mut fenced = false;
    let mut found = Vec::new();
    for line in text.lines() {
        if line.starts_with("```") {
            fenced = !fenced;
        } else if fenced {
            found.push(line.trim().to_owned());
        } else {
            found.extend(line.split('`').skip(1).step_by(2).map(str::to_owned));
        }
    }
    found.retain(|code| code.starts_with(&format!("{command} ")));
    found
}

#[test]
fn every_command_the_skill_shows_is_one_this_cli_runs() {
    let (command, text) = skill();
    let shown = commands(&text, command);
    for subcommand in ["file", "messages", "context", "search", "artifacts", "sync"] {
        let named = format!("{command} {subcommand} ");
        assert!(shown.iter().any(|code| format!("{code} ").starts_with(&named)), "{named}in {shown:?}");
    }
    for code in shown {
        let filled = SAMPLES
            .iter()
            .fold(code.clone(), |code, (placeholder, sample)| code.replace(placeholder, sample));
        assert!(!filled.contains('<'), "give the placeholders of `{code}` a sample in SAMPLES");
        if let Err(err) = Cli::try_parse_from(filled.split_whitespace()) {
            panic!("the Skill shows `{code}`, which this CLI does not run:\n{err}");
        }
    }
}

#[test]
fn the_skill_is_named_after_the_command_and_says_when_to_use_it() {
    let (command, text) = skill();
    let front =
        text.strip_prefix("---\n").and_then(|rest| rest.split_once("\n---\n")).map(|(front, _)| front);
    let front = front.expect("the Skill starts with YAML front matter between --- lines");
    let field = |key: &str| front.lines().find_map(|line| line.strip_prefix(&format!("{key}: ")));
    // Agents load a skill whose name matches its folder, which Catch names after the command, in
    // lowercase letters, digits and hyphens, with a description of at most 1,024 characters.
    assert_eq!(field("name"), Some(command));
    let description = field("description").expect("a description");
    assert!(!description.is_empty() && description.chars().count() <= 1024, "{description}");
    // A colon and a space would end a plain YAML value early.
    assert!(!description.contains(": "), "{description}");
    assert!(!text.contains("{{"), "every placeholder is filled:\n{text}");
}
