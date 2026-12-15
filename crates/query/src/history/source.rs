use std::io::{self, BufRead, BufReader, Read};
use std::path::Path;

use catch_domain::{ArchivedHistory, ChatHistory, HistoryIssue, HistoryNotice};
use catch_source::{SourceAdapter, open_jsonl_at, open_jsonl_snapshot};
use catch_store::{Reader, SessionFile};

use super::{
    FILE_BUDGET, HistoryCache, HistoryError,
    entries::Entries,
    lines::{Line, Lines},
    projection::Projection,
    scope::LinkedBranch,
};

const BRANCH_HEADER_LIMIT: u64 = 1024 * 1024;

pub(super) fn file_entries(
    cache: Option<&HistoryCache>,
    adapter: &SourceAdapter,
    reader: &Reader,
    file: &SessionFile,
    session_id: &str,
    branch: Option<&LinkedBranch>,
    history: &mut ChatHistory,
) -> Result<Entries, HistoryError> {
    let projection = Projection { adapter, file, session_id, branch };
    let raw = match cache {
        Some(cache) => cache.original(&projection),
        None => adapter
            .reader
            .source_path(Path::new(&file.path))
            .and_then(|path| open_jsonl_snapshot(&path))
            .map_err(ReadError::from)
            .and_then(|source| {
                let mut lines = Lines::new(source);
                collect(&projection, || lines.next(), true)
            }),
    };
    match raw {
        Ok(entries) => {
            history.source_available = true;
            Ok(entries)
        }
        Err(ReadError::Limit) => Err(HistoryIssue::ReadLimit.into()),
        Err(ReadError::Archive(reason)) => {
            history.notice = Some(HistoryNotice::Archive { reason });
            archived(&projection, reader)
        }
    }
}

pub(super) enum ReadError {
    Archive(ArchivedHistory),
    Limit,
}

impl From<io::Error> for ReadError {
    fn from(error: io::Error) -> Self {
        Self::Archive(match error.kind() {
            io::ErrorKind::NotFound => ArchivedHistory::SourceMissing,
            io::ErrorKind::PermissionDenied => {
                ArchivedHistory::SourcePermissionDenied { detail: catch_domain::SystemText::of(&error) }
            }
            _ => ArchivedHistory::SourceUnreadable { detail: catch_domain::SystemText::of(&error) },
        })
    }
}

pub(super) fn collect(
    projection: &Projection<'_>,
    mut next_line: impl FnMut() -> io::Result<Option<Line>>,
    original: bool,
) -> Result<Entries, ReadError> {
    let mut current = next_line()?;
    if original {
        projection.check_header(current.as_ref()).map_err(ReadError::Archive)?;
    }
    let mut collector = Collector::new(projection);
    while let Some(line) = current {
        collector.push(line)?;
        current = next_line()?;
    }
    collector.finish()
}

/// The file's archived records, read block by block, so that a conversation over the budget
/// stops at it rather than after the whole archive was read.
fn archived(projection: &Projection<'_>, reader: &Reader) -> Result<Entries, HistoryError> {
    let file = projection.file;
    let mut collector = Collector::new(projection);
    reader
        .each_record(file.id, file.version, 0, |sequence, text| {
            let line =
                Line { sequence, length: text.len() as u64, text: Some(text.to_owned()), offset: None };
            collector.push(line).map_err(|_| HistoryError::from(HistoryIssue::ReadLimit))
        })
        .and_then(|()| collector.finish().map_err(|_| HistoryIssue::ReadLimit.into()))
}

/// Projects lines given one at a time. A line is projected once the line after it is known, as
/// the projection pairs a tool call with its result.
struct Collector<'a> {
    projection: &'a Projection<'a>,
    entries: Entries,
    previous: Option<Line>,
    pending: Option<Line>,
}

impl<'a> Collector<'a> {
    fn new(projection: &'a Projection<'a>) -> Self {
        Self { projection, entries: Entries::default(), previous: None, pending: None }
    }

    fn push(&mut self, line: Line) -> Result<(), ReadError> {
        match self.pending.replace(line) {
            Some(current) => self.project(current),
            None => Ok(()),
        }
    }

    fn finish(mut self) -> Result<Entries, ReadError> {
        if let Some(current) = self.pending.take() {
            self.project(current)?;
        }
        Ok(self.entries)
    }

    fn project(&mut self, line: Line) -> Result<(), ReadError> {
        self.projection.append(&mut self.entries, self.previous.as_ref(), &line, self.pending.as_ref());
        if self.entries.bytes > FILE_BUDGET {
            return Err(ReadError::Limit);
        }
        self.previous = Some(line);
        Ok(())
    }
}

pub(super) fn original_header(path: &Path) -> io::Result<String> {
    let mut header = Vec::new();
    BufReader::new(open_jsonl_at(path, 0)?).take(BRANCH_HEADER_LIMIT).read_until(b'\n', &mut header)?;
    if !header.ends_with(b"\n") {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "Missing complete child session header"));
    }
    Ok(catch_source::decode_jsonl_line(&header))
}

/// Every listed record with a detail is hashed, so a long session hashes most of its bytes. xxh3
/// is a dependency, optimized in debug builds too; std's SipHash is compiled with the caller.
pub(super) fn checksum(record: &str) -> String {
    format!("{:x}", xxhash_rust::xxh3::xxh3_64(record.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_history_ui_contract_preserves_the_typed_reason_and_diagnostic() {
        let error = io::Error::new(io::ErrorKind::PermissionDenied, "source read denied");
        let ReadError::Archive(reason) = ReadError::from(error) else { panic!() };
        assert!(matches!(reason, ArchivedHistory::SourcePermissionDenied { .. }));
        let notice = HistoryNotice::Archive { reason };
        let actual = serde_json::to_value(&notice).unwrap();
        let path =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/ui-contract/history-permission.json");
        if std::env::var_os("UPDATE_UI_CONTRACT").is_some() {
            std::fs::write(&path, serde_json::to_string_pretty(&actual).unwrap() + "\n").unwrap();
        }
        let expected: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        assert_eq!(actual, expected);
        assert_eq!(notice.memory_bytes(), std::mem::size_of::<HistoryNotice>() + "source read denied".len());
        assert!(matches!(
            ReadError::from(io::Error::from(io::ErrorKind::NotFound)),
            ReadError::Archive(ArchivedHistory::SourceMissing)
        ));
        assert!(matches!(
            ReadError::from(io::Error::from(io::ErrorKind::InvalidData)),
            ReadError::Archive(ArchivedHistory::SourceUnreadable { .. })
        ));
    }
}
