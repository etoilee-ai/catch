use std::collections::HashMap;

use catch_domain::{ChatHistoryBranch, HistoryIssue};
use catch_source::{HistoryBranchOrigin, SourceAdapter};
use catch_store::{Reader, SessionFile};

use super::HistoryError;

pub(super) struct LinkedBranch {
    pub(super) origin: HistoryBranchOrigin,
    pub(super) cwd: Option<String>,
    pub(super) git_branch: Option<String>,
}

impl LinkedBranch {
    pub(super) fn matches_record(&self, adapter: &SourceAdapter, record: &str) -> bool {
        adapter.parser.history_branch_origin(record).is_some_and(|origin| self.matches(&origin))
    }

    pub(super) fn conflicts_with(&self, adapter: &SourceAdapter, record: &str) -> bool {
        adapter.parser.history_branch_origin(record).is_some_and(|origin| !self.matches(&origin))
    }

    fn matches(&self, origin: &HistoryBranchOrigin) -> bool {
        origin.id == self.origin.id && origin.session_id == self.origin.session_id
    }
}

pub(super) struct HistoryScope {
    pub(super) files: Vec<SessionFile>,
    pub(super) branch: Option<LinkedBranch>,
    pub(super) branches: Vec<ChatHistoryBranch>,
}

pub(super) fn history_scope(
    reader: &Reader,
    adapter: &SourceAdapter,
    session_id: &str,
    branch_id: Option<&str>,
) -> Result<HistoryScope, HistoryError> {
    let mut linked = linked_files(reader, adapter, session_id, branch_id)?;
    if branch_id.is_some() {
        let (file, branch) = linked.pop().ok_or(HistoryIssue::BranchDetached)?;
        return Ok(HistoryScope { files: vec![file], branch: Some(branch), branches: Vec::new() });
    }
    linked.sort_unstable_by_key(|(file, _)| file.id);
    let branches = linked.into_iter().map(|(file, branch)| summary(file.id, branch)).collect();
    Ok(HistoryScope { files: reader.session_files(adapter.id.as_str(), session_id)?, branch: None, branches })
}

pub(crate) struct SearchScope {
    pub files: Vec<i64>,
    pub branches: HashMap<String, ChatHistoryBranch>,
}

pub(crate) fn search_scope(
    reader: &Reader,
    adapter: &SourceAdapter,
    session_id: &str,
) -> catch_store::Result<SearchScope> {
    let mut files = reader
        .session_files(adapter.id.as_str(), session_id)?
        .into_iter()
        .map(|file| file.id)
        .collect::<Vec<_>>();
    let mut branches = HashMap::new();
    for (file, branch) in linked_files(reader, adapter, session_id, None)? {
        files.push(file.id);
        branches.insert(file.id.to_string(), summary(file.id, branch));
    }
    Ok(SearchScope { files, branches })
}

fn summary(file_id: i64, branch: LinkedBranch) -> ChatHistoryBranch {
    ChatHistoryBranch {
        id: branch.origin.id,
        record_prefix: format!("{file_id}/"),
        label: branch.origin.label,
    }
}

fn linked_files(
    reader: &Reader,
    adapter: &SourceAdapter,
    session_id: &str,
    branch_id: Option<&str>,
) -> catch_store::Result<Vec<(SessionFile, LinkedBranch)>> {
    let agent = adapter.id.as_str();
    let mut sidechains = HashMap::new();
    for file in reader.session_sidechains(agent, session_id)? {
        let Some(header) = reader.first_record(file.id, file.version)? else { continue };
        let Some(origin) = adapter.parser.history_branch_origin(&header) else { continue };
        if origin.session_id != session_id || branch_id.is_some_and(|id| id != origin.id) {
            continue;
        }
        let parsed = adapter.parser.parse(&header);
        let branch = LinkedBranch {
            origin,
            cwd: parsed.cwd,
            git_branch: parsed.git_branch.filter(|branch| !branch.trim().is_empty()),
        };
        // A duplicated identity does not select one file arbitrarily.
        sidechains
            .entry(branch.origin.id.clone())
            .and_modify(|known| *known = None)
            .or_insert(Some((file, branch)));
    }
    Ok(sidechains.into_values().flatten().collect())
}
