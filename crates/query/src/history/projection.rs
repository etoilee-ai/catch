use catch_domain::{ArchivedHistory, ChatEntryNotice, ChatKind, HistoryItem};
use catch_source::{HistoryNeighbors, HistoryRecord, SourceAdapter};
use catch_store::SessionFile;

use super::{entries::Entries, lines::Line, scope::LinkedBranch, source::checksum};

pub(super) struct Projection<'a> {
    pub adapter: &'a SourceAdapter,
    pub file: &'a SessionFile,
    pub session_id: &'a str,
    pub branch: Option<&'a LinkedBranch>,
}

impl Projection<'_> {
    pub fn check_header(&self, line: Option<&Line>) -> Result<(), ArchivedHistory> {
        if let Some(branch) = self.branch
            && !line
                .and_then(|line| line.text.as_deref())
                .is_some_and(|text| text.len() < 1024 * 1024 && branch.matches_record(self.adapter, text))
        {
            return Err(ArchivedHistory::BranchChanged);
        }
        Ok(())
    }

    pub fn append(&self, entries: &mut Entries, previous: Option<&Line>, line: &Line, next: Option<&Line>) {
        let id = format!("{}/{}", self.file.id, line.sequence);
        let Some(record) = line.text.as_deref() else {
            let mut entry = catch_source::history::item(&id, ChatKind::Notice, String::new()).entry;
            entry.notice = Some(ChatEntryNotice::RecordTooLarge {
                bytes: u32::try_from(line.length).unwrap_or(u32::MAX),
            });
            entries.insert(id, entry);
            return;
        };
        let next_id = next.map(|line| format!("{}/{}", self.file.id, line.sequence));
        let neighbors = HistoryNeighbors {
            archived: line.offset.is_none(),
            previous: previous.and_then(|line| line.text.as_deref()),
            next: next.and_then(|line| line.text.as_deref()).zip(next_id.as_deref()),
        };
        let Some(history) = self.project_record(record, &id, neighbors) else { return };
        let mut record_checksum = None;
        for HistoryItem { mut entry, logical_id, detail } in history.items {
            entry.at = history.at;
            let detail_id = entry.id.clone();
            if entry.kind == ChatKind::Tool {
                entry.source_aliases.insert(id.clone());
            }
            if detail.is_some()
                && let Some(offset) = line.offset
            {
                super::preview::list_tail(&mut entry);
                entry.id = format!(
                    "source/{}/{}/{offset}/{}/{}/{}/{}",
                    self.file.id,
                    self.file.version,
                    line.length,
                    line.sequence,
                    record_checksum.get_or_insert_with(|| checksum(record)),
                    detail_id
                );
                if entry.kind == ChatKind::User {
                    entry.source_aliases.insert(detail_id.clone());
                }
            }
            entries.insert(logical_id.unwrap_or(detail_id), entry);
        }
    }

    fn project_record(
        &self,
        record: &str,
        id: &str,
        neighbors: HistoryNeighbors<'_>,
    ) -> Option<HistoryRecord> {
        let archived = neighbors.archived;
        let history = if let Some(branch) = self.branch {
            let parsed = self.adapter.parser.parse(record);
            if parsed.session_id.as_deref().is_some_and(|id| id != self.session_id)
                || branch.conflicts_with(self.adapter, record)
            {
                return None;
            }
            HistoryRecord {
                session_id: parsed.session_id,
                at: parsed.at,
                items: catch_source::history::list_items(
                    self.adapter.parser.history_branch_items(record, id, Some(neighbors)),
                    archived,
                ),
            }
        } else {
            self.adapter.parser.history_record(record, id, self.session_id, neighbors)
        };
        (!history.session_id.as_deref().is_some_and(|id| id != self.session_id)).then_some(history)
    }
}
