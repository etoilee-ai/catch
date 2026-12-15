//! `catch messages`: a conversation's prompts and replies whole, by the numbers `catch search` gives
//! the messages it matched, whose snippets it cuts.

use catch_domain::Sender;
use catch_engine::conversation_messages::{ConversationMessages, conversation_messages};
use catch_store::Reader;

use crate::search::masked_notice;
use crate::{Outcome, format_time, json, project_label};

pub(crate) fn run(
    reader: &Reader,
    agent: &str,
    session_id: &str,
    around: Option<u32>,
    json: bool,
) -> anyhow::Result<Outcome> {
    let read = conversation_messages(reader, agent, session_id, around)?;
    if let Some(number) = around
        && read.messages.is_empty()
        && read.total > 0
    {
        anyhow::bail!(
            "this conversation has no message {number}: its messages are numbered 1 to {}",
            read.total
        );
    }
    if json {
        json::print(&json::Messages::of(&read))?;
    } else {
        print(&read);
    }
    if read.masked > 0 {
        eprintln!("catch: {}", masked_notice(read.masked));
    }
    Ok(Outcome::of_list(read.messages.is_empty()))
}

/// The conversation and which of its messages follow, then each one under its number, who said it
/// and when, its lines indented.
fn print(read: &ConversationMessages) {
    let session = &read.session;
    let shown = match (read.messages.first(), read.messages.last()) {
        (Some((first, _)), Some((last, _))) => format!("messages {first}-{last} of {}", read.total),
        _ => "no prompts or replies".to_owned(),
    };
    println!(
        "{}  {}  {}  {shown}",
        session.agent.as_str(),
        project_label(&session.project_id),
        session.session_id
    );
    for (number, message) in &read.messages {
        let who = match message.sender {
            Sender::User => "you",
            Sender::Agent => "agent",
        };
        println!("\n#{number}  {}  {who}:", format_time(message.at));
        for line in message.text.trim_end().lines() {
            if line.is_empty() {
                println!();
            } else {
                println!("  {line}");
            }
        }
    }
}
