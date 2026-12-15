//! The adapters' parser wrapped so it stops on the records a fault names.

use std::sync::{Arc, PoisonError, RwLock};

use catch_domain::ParsedRecord;
use catch_source::{HistoryNeighbors, HistoryRecord, SourceParser};

/// A parser that panics on a record holding one of `texts`, as a parser that fails does; every
/// other record, and every history read, goes to the agent's own parser.
pub(super) struct Isolating {
    pub(super) parser: Box<dyn SourceParser>,
    pub(super) texts: Arc<RwLock<Vec<String>>>,
}

impl SourceParser for Isolating {
    fn parse(&self, record: &str) -> ParsedRecord {
        let texts = self.texts.read().unwrap_or_else(PoisonError::into_inner);
        if let Some(text) = texts.iter().find(|text| record.contains(text.as_str())) {
            panic!("catch-dev-server isolates records holding {text:?}");
        }
        drop(texts);
        self.parser.parse(record)
    }

    fn file_patches(&self, record: &str) -> Vec<(String, Vec<catch_domain::PatchHunk>)> {
        self.parser.file_patches(record)
    }

    fn redact_archived(&self, record: &str) -> Option<String> {
        self.parser.redact_archived(record)
    }

    fn parse_version(&self) -> u32 {
        self.parser.parse_version()
    }

    fn history(&self, record: &str, id: &str) -> Vec<catch_domain::HistoryItem> {
        self.parser.history(record, id)
    }

    fn history_with_neighbors(
        &self,
        record: &str,
        id: &str,
        neighbors: HistoryNeighbors<'_>,
    ) -> Vec<catch_domain::HistoryItem> {
        self.parser.history_with_neighbors(record, id, neighbors)
    }

    fn history_record(
        &self,
        record: &str,
        id: &str,
        session_id: &str,
        neighbors: HistoryNeighbors<'_>,
    ) -> HistoryRecord {
        self.parser.history_record(record, id, session_id, neighbors)
    }

    fn history_branch_origin(&self, record: &str) -> Option<catch_source::HistoryBranchOrigin> {
        self.parser.history_branch_origin(record)
    }

    fn history_branch_items(
        &self,
        record: &str,
        id: &str,
        neighbors: Option<HistoryNeighbors<'_>>,
    ) -> Vec<catch_domain::HistoryItem> {
        self.parser.history_branch_items(record, id, neighbors)
    }
}
