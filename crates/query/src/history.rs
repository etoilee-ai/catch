//! A conversation's history for the conversation page, read from the agent's own files through its
//! adapter, or one child conversation linked to it.

mod cache;
mod cached_file;
mod detail;
mod entries;
pub(crate) mod lines;
mod owners;
mod preview;
mod projection;
mod response;
mod scope;
mod source;
pub use response::conditional_response;

use catch_domain::{ChatHistory, HistoryIssue, HistoryNotice};
use catch_source::SourceAdapter;
use catch_store::Reader;

pub use cache::HistoryCache;
pub use detail::{detail, detail_scoped, image_preview_scoped};
use entries::HistoryEntries;
pub(crate) use scope::search_scope;
use scope::{HistoryScope, history_scope};
use source::file_entries;

/// Why a conversation's history could not be read.
#[derive(Debug, thiserror::Error)]
pub enum HistoryError {
    #[error("{0}")]
    Store(#[from] catch_store::StoreError),
    #[error(transparent)]
    Unavailable(#[from] HistoryIssue),
}

/// Budget for the returned, logically merged history, independent of source-file size.
pub const HISTORY_BUDGET: usize = 32 * 1024 * 1024;

// A file can shrink after merging with a later file; this is only a working-memory guard.
const FILE_BUDGET: usize = HISTORY_BUDGET + 64 * 1024 * 1024;

pub fn read(
    adapters: &[SourceAdapter],
    reader: &Reader,
    agent: &str,
    session_id: &str,
) -> Result<ChatHistory, HistoryError> {
    read_scoped(adapters, reader, agent, session_id, None)
}

pub fn read_scoped(
    adapters: &[SourceAdapter],
    reader: &Reader,
    agent: &str,
    session_id: &str,
    branch_id: Option<&str>,
) -> Result<ChatHistory, HistoryError> {
    read_with_cache(None, adapters, reader, agent, session_id, branch_id)
}

impl HistoryCache {
    pub fn read_scoped(
        &self,
        adapters: &[SourceAdapter],
        reader: &Reader,
        agent: &str,
        session_id: &str,
        branch_id: Option<&str>,
    ) -> Result<ChatHistory, HistoryError> {
        read_with_cache(Some(self), adapters, reader, agent, session_id, branch_id)
    }
}

fn read_with_cache(
    cache: Option<&HistoryCache>,
    adapters: &[SourceAdapter],
    reader: &Reader,
    agent: &str,
    session_id: &str,
    branch_id: Option<&str>,
) -> Result<ChatHistory, HistoryError> {
    let session = reader.session(agent, session_id)?.ok_or(HistoryIssue::ConversationRemoved)?;
    let adapter = adapters
        .iter()
        .find(|a| a.id.as_str() == agent)
        .ok_or_else(|| HistoryIssue::AdapterUnavailable { agent: agent.to_owned() })?;
    let HistoryScope { files, branch, branches } = history_scope(reader, adapter, session_id, branch_id)?;
    let (cwd, git_branch) = match &branch {
        Some(branch) => (branch.cwd.clone(), branch.git_branch.clone()),
        None => (session.cwd, reader.session_git_branch(agent, session_id)?),
    };
    let mut history = ChatHistory {
        agent: agent.into(),
        session_id: session_id.into(),
        cwd,
        git_branch,
        branches,
        archived: branch.is_none().then_some(session.archived),
        source_available: false,
        entries: Vec::new(),
        notice: None,
    };
    let mut entries = HistoryEntries::default();
    for (index, file) in files.into_iter().enumerate().rev() {
        let later_notice = history.notice.take();
        let file = file_entries(cache, adapter, reader, &file, session_id, branch.as_ref(), &mut history)?;
        history.notice = later_notice.or(history.notice);
        entries.prepend(file, index)?;
    }
    history.entries = entries.finish();
    let bytes = history.entries.iter().map(catch_domain::ChatEntry::memory_bytes).sum::<usize>()
        + history.notice.as_ref().map_or(0, HistoryNotice::memory_bytes);
    if bytes > HISTORY_BUDGET {
        return Err(HistoryIssue::ReadLimit.into());
    }
    Ok(history)
}

#[cfg(test)]
pub(crate) mod tests;
