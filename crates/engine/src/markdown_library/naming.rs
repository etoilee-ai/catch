//! Keep the display heading independent from the more restricted filesystem component.
use crate::context::UNNAMED_CONVERSATION;
use catch_store::MarkdownSession;
use chrono::{DateTime, Local};

pub(super) struct Name {
    pub title: String,
    pub filename: String,
}

// Match ideographic and full-width sentence boundaries as well as ASCII punctuation.
fn first_sentence(text: &str) -> &str {
    for (i, c) in text.char_indices() {
        let end = i + c.len_utf8();
        if "\u{3002}\u{ff01}\u{ff1f}!?".contains(c)
            || (c == '.'
                && text[end..].starts_with(char::is_whitespace)
                && !text[..i].chars().all(|ch| ch.is_ascii_digit()))
        {
            return &text[..end];
        }
    }
    text
}

fn heading(text: &str, prompt: bool) -> Option<String> {
    // Mask the full input before choosing a line or cutting a long token.
    let masked = catch_redact::redact(text).text;
    let line = masked.trim().lines().next()?;
    let text = if prompt { first_sentence(line) } else { line };
    let title = text.split_whitespace().collect::<Vec<_>>().join(" ");
    Some(title.chars().take(120).collect())
}

fn component(text: &str) -> String {
    let safe = text
        .chars()
        .take(48)
        .map(|c| {
            if c.is_control()
                || r#"\/:*?"<>|"#.contains(c)
                || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            {
                ' '
            } else {
                c
            }
        })
        .collect::<String>();
    safe.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim_matches([' ', '.'])
        .trim_end_matches([
            '\u{3002}', '\u{ff01}', '\u{ff1f}', '!', '\u{ff0c}', '\u{ff1a}', ',', ';', '\u{ff1b}', ' ',
        ])
        .to_owned()
}

fn reserved(stem: &str) -> bool {
    let base = stem.split('.').next().unwrap_or_default().trim_end().to_ascii_uppercase();
    matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
        || base
            .strip_prefix("COM")
            .or_else(|| base.strip_prefix("LPT"))
            .is_some_and(|n| n.chars().count() == 1 && "0123456789¹²³".contains(n))
}

pub(super) fn name(session: &MarkdownSession) -> Name {
    let started =
        session.started_at.and_then(DateTime::from_timestamp_millis).map(|at| at.with_timezone(&Local));
    let unnamed = || {
        started.map_or_else(
            || UNNAMED_CONVERSATION.to_owned(),
            |at| format!("{UNNAMED_CONVERSATION} {}", at.format("%H-%M")),
        )
    };
    let title = session
        .source_title
        .as_deref()
        .filter(|s| s.trim() != session.session_id)
        .and_then(|text| heading(text, false))
        .or_else(|| session.first_prompt.as_deref().and_then(|text| heading(text, true)))
        .unwrap_or_else(unnamed);
    let mut stem = component(&title);
    if stem.is_empty() {
        stem = unnamed();
    }
    if let Some(at) = started {
        stem = format!("{} {stem}", at.format("%Y-%m-%d"));
    } else if reserved(&stem) {
        stem.insert(0, '_');
    }
    Name { title, filename: format!("{stem}.md") }
}
