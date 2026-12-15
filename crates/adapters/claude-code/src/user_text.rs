//! What the text of a Claude Code user record is. Claude Code writes the user's words there, but
//! also slash command output, injected context (`isMeta`), compaction summaries and messages from
//! other agents (`origin.kind` other than `human`) and automatic desktop turns (`turnOrigin`).
//! The archive and parser share this classification, including SDK background helper provenance.

use std::borrow::Cow;

use serde_json::{Map, Value};

/// Text Claude Code writes as the user: command output and the caveat it adds before it.
const OUTPUT_PREFIXES: &[&str] =
    &["<local-command-", "<bash-stdout>", "<bash-stderr>", "<command-message>", "Caveat: "];

// These built-ins act on the CLI rather than asking the model to work. Unknown commands stay
// prompts, including custom skills. Reference: https://code.claude.com/docs/en/commands
const LOCAL_CONTROLS: &[&str] = &[
    "/usage",
    "/autocompact",
    "/cost",
    "/stats",
    "/status",
    "/context",
    "/help",
    "/clear",
    "/reset",
    "/new",
    "/config",
    "/settings",
    "/model",
    "/permissions",
    "/theme",
    "/tasks",
];

#[derive(Debug, PartialEq, Eq)]
pub enum UserText {
    /// The user stopped the agent.
    Interrupted,
    /// What the user sent the model, including skills and `!` shell commands.
    Typed(String),
    /// An explicit local control invocation, retained for history but never counted as a prompt.
    LocalCommand,
    /// Output or nothing at all; not the user's words.
    Other,
}

/// Whether a user record can hold the user's words at all.
pub fn by_user(record: &Map<String, Value>) -> bool {
    let flag = |key: &str| record.get(key).and_then(Value::as_bool).unwrap_or(false);
    !flag("isMeta")
        && !flag("isCompactSummary")
        && from_user(record.get("origin"))
        && record.get("promptSource").and_then(Value::as_str) != Some("system")
        // Legacy SDK turns use `sdk`; desktop now distinguishes human and automatic turns.
        && record
            .get("turnOrigin")
            .and_then(Value::as_str)
            .is_none_or(|kind| matches!(kind, "human" | "sdk"))
        && !crate::background_tasks::is_task(record)
}

/// A missing `origin` alone does not prove human input: desktop also records `turnOrigin`.
pub fn from_user(origin: Option<&Value>) -> bool {
    origin.and_then(|o| o.get("kind")).and_then(Value::as_str).is_none_or(|kind| kind == "human")
}

/// Busy-turn notifications also use queued commands; only an explicit human origin is input.
pub fn human_queued(attachment: &Value) -> bool {
    attachment["type"] == "queued_command" && attachment["origin"]["kind"] == "human"
}

/// Only the observed worktree context block is injected without `isMeta`. Generic reminder
/// tags can be user-authored; scalar prompts and explicitly human queued commands keep them.
pub fn is_worktree_reminder(content: &str) -> bool {
    let text = content.trim();
    text.starts_with("<system-reminder>\nYou are operating in a git worktree.\nWorktree path: ")
        && text.ends_with("\n</system-reminder>")
}

/// The parser and history join the same user text blocks, excluding known injected context.
pub fn content_text(content: &Value, injected_reminders: bool) -> Option<Cow<'_, str>> {
    match content {
        Value::String(text) => Some(Cow::Borrowed(text)),
        Value::Array(parts) => {
            let texts: Vec<_> = parts
                .iter()
                .filter(|part| part["type"] == "text")
                .filter_map(|part| part["text"].as_str())
                .filter(|text| !injected_reminders || !is_worktree_reminder(text))
                .collect();
            match texts.as_slice() {
                [] => None,
                [only] => Some(Cow::Borrowed(*only)),
                _ => Some(Cow::Owned(texts.join("\n"))),
            }
        }
        _ => None,
    }
}

pub fn classify(content: &str) -> UserText {
    let trimmed = content.trim();
    if trimmed.is_empty() {
        UserText::Other
    } else if trimmed.starts_with("[Request interrupted by user") {
        UserText::Interrupted
    } else if let Some(name) = between(trimmed, "<command-name>", "</command-name>") {
        let args = between(trimmed, "<command-args>", "</command-args>").unwrap_or_default();
        if local_control(trimmed).is_some() {
            UserText::LocalCommand
        } else {
            UserText::Typed(format!("{name} {args}").trim().to_owned())
        }
    } else if let Some(input) = between(trimmed, "<bash-input>", "</bash-input>") {
        UserText::Typed(format!("!{input}"))
    } else if OUTPUT_PREFIXES.iter().any(|prefix| trimmed.starts_with(prefix)) {
        UserText::Other
    } else {
        UserText::Typed(content.to_owned())
    }
}

/// The history path needs only local controls, without copying a normal prompt's whole body.
pub fn local_command(content: &str) -> Option<String> {
    let (name, args) = local_control(content.trim())?;
    Some(format!("{name} {args}").trim().to_owned())
}

/// Only a complete source envelope establishes an invocation; a slash in prose is ordinary text.
fn local_control(text: &str) -> Option<(&str, &str)> {
    let parts = if let Some((name, rest)) = tag(text, "<command-name>", "</command-name>") {
        tag(rest, "<command-message>", "</command-message>").map(|(_, rest)| (name, rest))
    } else {
        tag(text, "<command-message>", "</command-message>")
            .and_then(|(_, rest)| tag(rest, "<command-name>", "</command-name>"))
    };
    let (name, rest) = parts?;
    let (args, tail) = tag(rest, "<command-args>", "</command-args>")?;
    let (name, args) = (name.trim(), args.trim());
    // Focus instructions are model input; an empty compaction only manages context.
    let local = LOCAL_CONTROLS.contains(&name) || name == "/compact" && args.is_empty();
    (local && tail.trim().is_empty()).then_some((name, args))
}

fn tag<'a>(text: &'a str, open: &str, close: &str) -> Option<(&'a str, &'a str)> {
    text.trim_start().strip_prefix(open)?.split_once(close)
}

fn between<'a>(text: &'a str, open: &str, close: &str) -> Option<&'a str> {
    let start = text.find(open)? + open.len();
    let end = text[start..].find(close)? + start;
    Some(text[start..end].trim())
}
