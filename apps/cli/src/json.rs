//! `--json`: each command's result as one JSON object on stdout instead of text (ADR-0015 §5). It
//! holds the facts the text prints and the counts its notices give of what the result leaves out;
//! other notices and errors stay on stderr as text.

use std::io::Write;

use catch_domain::{Artifact, ArtifactKind, Millis, Sender};
use catch_engine::SyncReport;
use catch_engine::conversation_messages::ConversationMessages;
use catch_store::{ConversationHit, Said, SourceCounts};
use serde::Serialize;

use crate::complete_reads::CompleteRead;

/// Prints `result` as one line of JSON.
pub(crate) fn print(result: &impl Serialize) -> anyhow::Result<()> {
    let mut out = std::io::stdout().lock();
    serde_json::to_writer(&mut out, result)?;
    writeln!(out)?;
    Ok(())
}

/// RFC 3339 in UTC with milliseconds; none for a record without a time.
pub(crate) fn time(at: Option<Millis>) -> Option<String> {
    let format = time::macros::format_description!(
        "[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z"
    );
    at.and_then(|ms| time::OffsetDateTime::from_unix_timestamp_nanos(i128::from(ms) * 1_000_000).ok())
        .and_then(|t| t.format(&format).ok())
}

/// A conversation's project: its root directory, none when the conversation is in no project,
/// either unclassified or not grouped yet.
#[derive(Serialize)]
pub(crate) struct Project<'a> {
    project: Option<&'a str>,
    project_pending: bool,
}

impl<'a> Project<'a> {
    pub(crate) fn of(project_id: &'a str) -> Self {
        match project_id {
            "" => Self { project: None, project_pending: false },
            catch_domain::PENDING_PROJECT_ID => Self { project: None, project_pending: true },
            root => Self { project: Some(root), project_pending: false },
        }
    }
}

/// `catch sync`.
#[derive(Serialize)]
pub(crate) struct Synced<'a> {
    files_seen: u32,
    files_read: u32,
    files_rewritten: u32,
    records_added: u64,
    failures: Vec<Failure<'a>>,
    sources: Vec<Source<'a>>,
}

#[derive(Serialize)]
struct Failure<'a> {
    path: String,
    agent: &'a str,
    reason: String,
}

#[derive(Serialize)]
struct Source<'a> {
    agent: &'a str,
    files: u32,
    sessions: u32,
    unknown_records: u32,
}

impl<'a> Synced<'a> {
    pub(crate) fn of(report: &'a SyncReport, sources: &'a [SourceCounts]) -> Self {
        let failures = report.failures.iter().map(|failure| Failure {
            path: failure.path.display().to_string(),
            agent: failure.agent.as_str(),
            reason: failure.why(),
        });
        let sources = sources.iter().map(|counts| Source {
            agent: counts.agent.as_str(),
            files: counts.files,
            sessions: counts.sessions,
            unknown_records: crate::unknown_records(counts),
        });
        Self {
            files_seen: report.files_seen,
            files_read: report.files_read,
            files_rewritten: report.files_rewritten,
            records_added: report.records_added,
            failures: failures.collect(),
            sources: sources.collect(),
        }
    }
}

/// `catch search`.
#[derive(Serialize)]
pub(crate) struct Found<'a> {
    hits: Vec<Hit<'a>>,
    /// Conversations that match and are archived or in a project the user hid.
    left_out: u32,
    /// Directories the user excluded: Catch keeps nothing from them, so it cannot search them.
    excluded_directories: usize,
    /// Secrets masked in the messages the snippets are taken from.
    masked: u32,
    /// When a sync last read every file of each agent: how far an empty result can be trusted.
    sources: Vec<CompleteRead<'a>>,
}

/// A conversation, by its best-matching message.
#[derive(Serialize)]
struct Hit<'a> {
    at: Option<String>,
    agent: &'a str,
    session_id: &'a str,
    #[serde(flatten)]
    project: Project<'a>,
    /// `prompt` or `reply`: who wrote the message the snippet is from.
    said: &'static str,
    /// That message's number in the conversation, which `catch messages` reads it by.
    message: u32,
    /// Whether one message of the conversation holds every word of the query; when not, it
    /// matches only some of them.
    every_word: bool,
    snippet: &'a str,
    /// The words that matched, as [start, end) in Unicode scalar values of the snippet.
    highlights: &'a [(u32, u32)],
}

impl<'a> Found<'a> {
    pub(crate) fn of(
        found: &'a [ConversationHit],
        left_out: u32,
        excluded_directories: usize,
        masked: u32,
        sources: Vec<CompleteRead<'a>>,
    ) -> Self {
        let hits = found.iter().map(|found| Hit {
            at: time(found.hit.at),
            agent: found.hit.session.agent.as_str(),
            session_id: &found.hit.session.session_id,
            project: Project::of(&found.hit.session.project_id),
            said: match found.said {
                Said::Prompt => "prompt",
                Said::Reply => "reply",
            },
            message: found.message,
            every_word: found.every_word,
            snippet: &found.hit.snippet,
            highlights: &found.hit.highlights,
        });
        Self { hits: hits.collect(), left_out, excluded_directories, masked, sources }
    }
}

/// `catch messages`.
#[derive(Serialize)]
pub(crate) struct Messages<'a> {
    agent: &'a str,
    session_id: &'a str,
    #[serde(flatten)]
    project: Project<'a>,
    /// How many prompts and replies the conversation has, of which `messages` holds those read.
    total: u32,
    messages: Vec<Numbered<'a>>,
    /// Secrets masked in them.
    masked: u32,
}

#[derive(Serialize)]
struct Numbered<'a> {
    /// Its number in the conversation, from 1, as `catch search` gives it.
    message: u32,
    at: Option<String>,
    /// `prompt` or `reply`.
    said: &'static str,
    text: &'a str,
}

impl<'a> Messages<'a> {
    pub(crate) fn of(read: &'a ConversationMessages) -> Self {
        let messages = read.messages.iter().map(|(number, message)| Numbered {
            message: *number,
            at: time(message.at),
            said: match message.sender {
                Sender::User => "prompt",
                Sender::Agent => "reply",
            },
            text: &message.text,
        });
        Self {
            agent: read.session.agent.as_str(),
            session_id: &read.session.session_id,
            project: Project::of(&read.session.project_id),
            total: read.total,
            messages: messages.collect(),
            masked: read.masked,
        }
    }
}

/// `catch artifacts`.
#[derive(Serialize)]
pub(crate) struct Artifacts<'a> {
    artifacts: Vec<Written<'a>>,
}

#[derive(Serialize)]
struct Written<'a> {
    written_at: Option<String>,
    agent: &'a str,
    kind: &'static str,
    path: &'a str,
    /// Moved or deleted since the agent wrote it.
    missing: bool,
    references: Vec<Referenced<'a>>,
    /// Its links lead to more pages than Catch reads at once.
    references_cut: bool,
}

#[derive(Serialize)]
struct Referenced<'a> {
    path: &'a str,
    missing: bool,
}

impl<'a> Artifacts<'a> {
    pub(crate) fn of(artifacts: &'a [Artifact]) -> Self {
        let artifacts = artifacts.iter().map(|artifact| Written {
            written_at: time(artifact.written_at),
            agent: artifact.agent.as_str(),
            kind: match artifact.kind {
                ArtifactKind::Document => "document",
                ArtifactKind::WebPage => "web_page",
                ArtifactKind::Spreadsheet => "spreadsheet",
                ArtifactKind::Image => "image",
            },
            path: &artifact.path,
            missing: artifact.missing,
            references: artifact
                .references
                .iter()
                .map(|used| Referenced { path: &used.path, missing: used.missing })
                .collect(),
            references_cut: artifact.references_cut,
        });
        Self { artifacts: artifacts.collect() }
    }
}

/// `catch context`: the Markdown it prints, and how many secrets it masked.
#[derive(Serialize)]
pub(crate) struct Context<'a> {
    pub(crate) markdown: &'a str,
    pub(crate) masked: u32,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_are_utc_with_milliseconds() {
        assert_eq!(time(Some(1_796_083_199_007)).as_deref(), Some("2026-11-30T23:59:59.007Z"));
        assert_eq!(time(None), None);
    }

    #[test]
    fn a_conversation_in_no_project_says_whether_grouping_is_pending() {
        let json = |id| serde_json::to_string(&Project::of(id)).unwrap();
        assert_eq!(json("/w/app"), r#"{"project":"/w/app","project_pending":false}"#);
        assert_eq!(json(""), r#"{"project":null,"project_pending":false}"#);
        assert_eq!(json(catch_domain::PENDING_PROJECT_ID), r#"{"project":null,"project_pending":true}"#);
    }
}
