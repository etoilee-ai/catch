//! `catch search`: the conversations that match, and what it did not search or list.

use std::io::IsTerminal;

use catch_store::{ConversationHit, Reader, Said};

use crate::complete_reads::CompleteReads;
use crate::{Outcome, format_time, json, project_label};

pub(crate) fn run(
    reader: &Reader,
    query: &str,
    limit: u32,
    reads: &CompleteReads,
    json: bool,
) -> anyhow::Result<Outcome> {
    let masked = catch_engine::conversation_search::find_conversations(reader, query, limit)?;
    let found = &masked.found;
    let left_out = reader.left_out_conversations(query)?;
    let excluded = reader.excluded_dirs()?.len();
    if json {
        json::print(&json::Found::of(found, left_out, excluded, masked.masked, reads.json()))?;
    } else {
        if found.is_empty() {
            // When only conversations left out match, the notice below says so.
            if left_out == 0 {
                println!("no prompt or reply contains any of: {query}");
            }
        } else if found.iter().all(|conversation| !conversation.every_word) {
            println!("no message holds every word of: {query}; these conversations hold some of them");
        }
        let color = std::io::stdout().is_terminal();
        for conversation in found {
            print_conversation(conversation, color);
        }
    }
    for notice in search_notices(left_out, excluded, masked.masked) {
        eprintln!("catch: {notice}");
    }
    eprintln!("catch: {}", reads.notice());
    Ok(Outcome::of_list(found.is_empty()))
}

/// What `catch search` did not search or list, so neither the user nor an agent that finds
/// nothing concludes it was never discussed (ADR-0015 §5).
fn search_notices(left_out: u32, excluded_dirs: usize, masked: u32) -> Vec<String> {
    let mut notices = Vec::new();
    match left_out {
        0 => {}
        1 => notices.push("1 conversation that matches is archived or in a project you hid".to_owned()),
        n => notices.push(format!("{n} conversations that match are archived or in projects you hid")),
    }
    // Catch keeps nothing from an excluded directory, so its matches cannot be counted, not even
    // as zero.
    match excluded_dirs {
        0 => {}
        1 => notices.push(
            "conversations in the directory you excluded are not searched: Catch keeps nothing from it"
                .to_owned(),
        ),
        n => notices.push(format!(
            "conversations in the {n} directories you excluded are not searched: Catch keeps nothing from them"
        )),
    }
    if masked > 0 {
        notices.push(masked_notice(masked));
    }
    notices
}

/// Masking can miss a secret, so output that masked any asks for a check (ADR-0004 §4).
pub(crate) fn masked_notice(masked: u32) -> String {
    format!("{masked} secrets masked. Check before pasting.")
}

/// The conversation, then the snippet of its best message after its number and who said it.
fn print_conversation(found: &ConversationHit, color: bool) {
    let hit = &found.hit;
    let session = &hit.session;
    let project = project_label(&session.project_id);
    let partial = if found.every_word { "" } else { "  (some words only)" };
    println!(
        "{}  {}  {}  {}{partial}",
        format_time(hit.at),
        session.agent.as_str(),
        project,
        session.session_id
    );
    let mut line = match found.said {
        Said::Prompt => format!("#{} you: ", found.message),
        Said::Reply => format!("#{} agent: ", found.message),
    };
    for (index, c) in hit.snippet.chars().enumerate() {
        let index = u32::try_from(index).unwrap_or(u32::MAX);
        if color && hit.highlights.iter().any(|&(start, _)| start == index) {
            line.push_str("\x1b[1m");
        }
        line.push(c);
        if color && hit.highlights.iter().any(|&(_, end)| end == index + 1) {
            line.push_str("\x1b[0m");
        }
    }
    println!("  {line}");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_a_search_did_not_search_or_list_is_said() {
        assert!(search_notices(0, 0, 0).is_empty());
        assert_eq!(
            search_notices(2, 3, 4),
            [
                "2 conversations that match are archived or in projects you hid",
                "conversations in the 3 directories you excluded are not searched: Catch keeps nothing from them",
                "4 secrets masked. Check before pasting.",
            ]
        );
        assert_eq!(
            search_notices(1, 1, 0),
            [
                "1 conversation that matches is archived or in a project you hid",
                "conversations in the directory you excluded are not searched: Catch keeps nothing from it",
            ]
        );
    }
}
