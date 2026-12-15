use catch_domain::{ChatReplyStage, Sender};
use catch_store::{MarkdownSession, Reader};
use std::fmt::Write;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

pub fn slug(text: &str) -> String {
    let cleaned: String = text
        .chars()
        .take(48)
        .map(|c| if c.is_alphanumeric() || "-_".contains(c) { c } else { ' ' })
        .collect();
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn timestamp(at: Option<i64>) -> String {
    at.and_then(|n| OffsetDateTime::from_unix_timestamp_nanos(i128::from(n) * 1_000_000).ok())
        .and_then(|time| time.format(&Rfc3339).ok())
        .unwrap_or_default()
}

pub fn conversation(
    reader: &Reader,
    session: &MarkdownSession,
    project: &str,
    title: &str,
) -> catch_store::Result<String> {
    let agent = session.agent.as_str();
    let id = &session.session_id;
    let mut out = format!("<!-- catch:conversation:2 -->\n\n# {title}\n\n{project} · {agent}\n\n");
    for (message, stage) in reader.markdown_messages(agent, id)? {
        let role = if message.sender == Sender::User { "user" } else { "assistant" };
        message_block(&mut out, role, message.at, &message.text, stage);
    }
    Ok(out)
}

fn message_block(out: &mut String, role: &str, at: Option<i64>, text: &str, stage: Option<ChatReplyStage>) {
    let phase = match stage {
        Some(ChatReplyStage::Interim) => " interim",
        Some(ChatReplyStage::Final) => " final",
        None => "",
    };
    let text = catch_redact::redact(text).text;
    let timestamp = timestamp(at);
    let stamp = if timestamp.is_empty() { "-" } else { &timestamp };
    let heading = if role == "user" { "User" } else { "Assistant" };
    // UTF-16 lengths let the reader retain authored headings, fences and marker-like text verbatim.
    let length = text.encode_utf16().count();
    let _ = writeln!(
        out,
        "<!-- catch:message {role} {stamp} {length}{phase} -->\n\n## {heading} {timestamp}\n\n{text}\n"
    );
}
