//! Parsed-conversation fixtures for development tools and engine contract tests only.

use catch_domain::{
    ChatIssue, ChatRunEnd, Cursor, DirLevel, FileRole, Fingerprint, GitEntry, Millis, Observation,
    ObservationStatus, ParsedRecord,
};
use catch_store::{FileKey, StoreError, Writer};
use serde::Deserialize;

/// One agent session file, as its adapter parses it.
#[derive(Clone, Deserialize)]
pub struct Conversation {
    agent: String,
    session_id: String,
    /// The agent keeps the file with the conversations the user archived.
    #[serde(default)]
    archived: bool,
    records: Vec<ParsedRecord>,
}

impl Conversation {
    /// The time of its latest record that has one.
    pub fn latest(&self) -> Option<Millis> {
        self.records.iter().filter_map(|record| record.at).max()
    }

    /// Moves every time it records by `by`.
    pub fn shift(&mut self, by: Millis) {
        for at in self.records.iter_mut().filter_map(|record| record.at.as_mut()) {
            *at += by;
        }
    }
}

/// A turn Catch ran in a conversation, as its writer records it for 要处理.
#[derive(Clone, Deserialize)]
pub struct Run {
    agent: String,
    session_id: String,
    started_at: Millis,
    /// When and how the turn ended; a run without them is still going.
    ended_at: Option<Millis>,
    end: Option<RunEnd>,
}

impl Run {
    /// The latest time recorded by this turn, including one that is still going.
    pub fn latest(&self) -> Millis {
        self.ended_at.map_or(self.started_at, |at| at.max(self.started_at))
    }

    /// Moves its start and end by `by`.
    pub fn shift(&mut self, by: Millis) {
        self.started_at += by;
        if let Some(at) = self.ended_at.as_mut() {
            *at += by;
        }
    }
}

/// How a recorded turn ended.
#[derive(Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RunEnd {
    Completed,
    Failed { reason: Option<ChatIssue> },
    Stopped,
    Quit,
}

impl From<&RunEnd> for ChatRunEnd {
    fn from(end: &RunEnd) -> Self {
        match end {
            RunEnd::Completed => Self::Completed,
            RunEnd::Failed { reason } => Self::Failed { reason: reason.clone() },
            RunEnd::Stopped => Self::Stopped,
            RunEnd::Quit => Self::Quit,
        }
    }
}

/// Records the turns Catch ran, as its writer does when they start and end.
pub fn load_runs(writer: &mut Writer, runs: &[Run]) -> Result<(), StoreError> {
    for run in runs {
        writer.start_chat_run(&run.agent, &run.session_id, run.started_at)?;
        if let (Some(at), Some(end)) = (run.ended_at, &run.end) {
            writer.end_chat_run(&run.agent, &run.session_id, at, &end.into())?;
        }
    }
    Ok(())
}

/// Archives conversations and their directory identities without reading real fixture paths.
pub fn load(writer: &mut Writer, home: &str, conversations: &[Conversation]) -> Result<(), StoreError> {
    for conversation in conversations {
        add(writer, conversation)?;
        // Grouping reuses this observation instead of looking for the directory on this machine.
        if let Some(cwd) = conversation.records.iter().find_map(|record| record.cwd.as_ref())
            && *cwd != home
        {
            let level = DirLevel {
                dir: cwd.clone(),
                git: Some(GitEntry::Repository),
                markers: Vec::new(),
                remote: None,
                remote_unread: None,
            };
            let observation = Observation {
                cwd: cwd.clone(),
                status: ObservationStatus::Resolved,
                issue: None,
                needs_recheck: false,
                levels: vec![level],
            };
            writer.put_observation(&observation, 1)?;
        }
    }
    Ok(())
}

/// Archives and indexes `conversation` as a sync of its file would.
fn add(writer: &mut Writer, conversation: &Conversation) -> Result<(), StoreError> {
    let path = format!("/{}/{}.jsonl", conversation.agent, conversation.session_id);
    let key = FileKey { agent: &conversation.agent, path: &path };
    let cursor = Cursor {
        offset: 1,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
        size: 1,
        modified: 0,
        compressed: false,
    };
    let lines = vec!["{}".to_owned(); conversation.records.len()];
    writer.append(key, FileRole::Main, &cursor, &lines, 1)?;
    for work in writer.reader().pending_index_work()? {
        let records = conversation.records.iter().map(|record| ParsedRecord {
            session_id: Some(conversation.session_id.clone()),
            ..record.clone()
        });
        let parsed: Vec<_> = (work.from_seq..).zip(records).collect();
        let next = work.from_seq + parsed.len() as u64;
        writer.apply_index(&work, &parsed, next)?;
    }
    if conversation.archived {
        writer.set_archived(key, true)?;
    }
    Ok(())
}
