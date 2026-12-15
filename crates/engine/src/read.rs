//! Reading one source file during a sync: following a file the agent moved, recording whether
//! the agent keeps it with archived conversations, and archiving what was appended unless its
//! conversation ran in an excluded directory.

use std::io;
use std::time::UNIX_EPOCH;

use catch_domain::Cursor;
use catch_source::{DiscoveredFile, RecordStream, SourceAdapter, SourceParser};
use catch_store::{FileKey, FileState, QuarantineReason, RecordsWrite, StoreError, Writer};

use crate::breadcrumb::Working;
use crate::quarantine::adapter as guard;
use crate::{EngineError, ReadFailure, SyncReport};

/// Archives what was appended to one file; returns how many records that was. `begin` records
/// the read as under way, for the breadcrumb that tells the next launch a read ended the process.
pub(crate) fn file(
    store: &mut Writer,
    adapter: &SourceAdapter,
    file: &DiscoveredFile,
    report: &mut SyncReport,
    begin: impl FnOnce() -> Working,
) -> Result<usize, EngineError> {
    let path = file.path.to_string_lossy();
    let key = FileKey { agent: adapter.id.as_str(), path: &path };
    let mut state = store.reader().file(key)?;
    if state.is_none() {
        // Moved by the agent, such as a Codex conversation the user archived or unarchived: the
        // archive keeps its records and reading position instead of reading it again. Whether the
        // file is still where it was is asked of the disk now, not of the discovery: a walk can
        // list a file the agent moves before the walk is over. A file still there is another file.
        for earlier in guard(QuarantineReason::ReaderPanic, || adapter.reader.moved_from(&file.path))? {
            let earlier_path = earlier.to_string_lossy();
            if store.reader().file(FileKey { agent: key.agent, path: &earlier_path })?.is_none() {
                continue;
            }
            let source = guard(QuarantineReason::ReaderPanic, || adapter.reader.source_path(&earlier))?;
            let exists = source.and_then(|path| adapter.reader.source_exists(&path));
            let exists = match exists {
                Ok(exists) => exists,
                Err(error) => {
                    // An uncheckable prior identity cannot safely become a second archive row.
                    report.failures.push(ReadFailure {
                        agent: adapter.id.clone(),
                        logical_path: file.path.clone(),
                        path: earlier,
                        problem: catch_domain::ReadProblem::System {
                            detail: catch_domain::SystemText::of(&error),
                        },
                        permission_denied: error.kind() == io::ErrorKind::PermissionDenied,
                    });
                    return Ok(0);
                }
            };
            if !exists && store.move_file(key.agent, &earlier_path, key.path)? {
                state = store.reader().file(key)?;
                break;
            }
        }
    }
    if state.as_ref().is_some_and(|state| state.archived != file.archived) {
        store.set_archived(key, file.archived)?;
    }
    let read = records(store, adapter, file, key, state.as_ref(), report, begin)?;
    // A file first found among the archived ones has a row to mark only once it was read.
    if state.is_none() && file.archived {
        store.set_archived(key, true)?;
    }
    Ok(read)
}

/// Records held before anything of a file is stored, to learn which conversation it holds and
/// where that ran; most records say so in their first lines. A file that does not by then is read
/// twice instead: once to learn it, once to store its records.
const LOOKAHEAD_BYTES: usize = 4 << 20;

/// Archives the records appended to a file since `state`'s cursor, one at a time.
fn records(
    store: &mut Writer,
    adapter: &SourceAdapter,
    file: &DiscoveredFile,
    key: FileKey<'_>,
    state: Option<&FileState>,
    report: &mut SyncReport,
    begin: impl FnOnce() -> Working,
) -> Result<usize, EngineError> {
    let refresh = guard(QuarantineReason::ReaderPanic, || {
        state.is_some_and(|s| !s.excluded && adapter.reader.needs_archive_refresh(s.strip_version, file.role))
    })?;
    let cursor = state.filter(|_| !refresh).map(|s| &s.cursor);
    // Only a file that changed since it was read gives the reader work, so a sync that reads
    // nothing writes no breadcrumb.
    let _working = changed(file, cursor).then(begin);
    let read = Read { adapter, file, key, cursor, refresh };
    match archive(store, &read, state.is_some_and(|state| state.excluded), report) {
        Ok(count) => Ok(count),
        Err(Stop::Fault(err)) => Err(err),
        // Gone since discovery, as a file the agent moved meanwhile: not a file Catch cannot
        // read. The sync that finds it where it went reads it.
        Err(Stop::Read(err)) if err.kind() == io::ErrorKind::NotFound => Ok(0),
        Err(Stop::Read(err)) if err.kind() == io::ErrorKind::InvalidData => {
            Err(EngineError::SourceFault(QuarantineReason::InvalidData))
        }
        Err(Stop::Read(err)) if err.kind() == io::ErrorKind::UnexpectedEof => {
            Err(EngineError::SourceFault(QuarantineReason::UnexpectedEof))
        }
        Err(Stop::Read(err)) => {
            let agent = adapter.id.clone();
            let path = guard(QuarantineReason::ReaderPanic, || adapter.reader.source_path(&file.path))?
                .unwrap_or_else(|_| file.path.clone());
            report.failures.push(ReadFailure {
                agent,
                logical_path: file.path.clone(),
                path,
                problem: catch_domain::ReadProblem::System { detail: catch_domain::SystemText::of(&err) },
                permission_denied: err.kind() == io::ErrorKind::PermissionDenied,
            });
            Ok(0)
        }
    }
}

/// Whether the size or time discovery observed differ from those the cursor kept of the file when
/// it was last read; without a cursor, everything is to be read.
fn changed(file: &DiscoveredFile, cursor: Option<&Cursor>) -> bool {
    let modified = file
        .modified
        .and_then(|at| at.duration_since(UNIX_EPOCH).ok())
        .and_then(|since| i64::try_from(since.as_millis()).ok());
    cursor.is_none_or(|cursor| file.size != Some(cursor.size) || modified != Some(cursor.modified))
}

/// Why archiving a file's records stopped before storing them.
enum Stop {
    /// The file is quarantined, or the store failed.
    Fault(EngineError),
    /// The file could not be read during this sync.
    Read(io::Error),
}

impl From<EngineError> for Stop {
    fn from(err: EngineError) -> Self {
        Self::Fault(err)
    }
}

impl From<StoreError> for Stop {
    fn from(err: StoreError) -> Self {
        Self::Fault(err.into())
    }
}

/// One read of a file's records.
struct Read<'a> {
    adapter: &'a SourceAdapter,
    file: &'a DiscoveredFile,
    key: FileKey<'a>,
    cursor: Option<&'a Cursor>,
    refresh: bool,
}

impl Read<'_> {
    fn open(&self) -> Result<Option<Box<dyn RecordStream + '_>>, Stop> {
        guard(QuarantineReason::ReaderPanic, || self.adapter.reader.open(self.file, self.cursor))?
            .map_err(Stop::Read)
    }

    fn parser(&self) -> &dyn SourceParser {
        self.adapter.parser.as_ref()
    }
}

/// Stores the file's records unless its conversation ran in an excluded directory, which is
/// decided before any of them is stored. A file already marked excluded stores none anyway and
/// only follows its cursor.
fn archive(
    store: &mut Writer,
    read: &Read<'_>,
    excluded: bool,
    report: &mut SyncReport,
) -> Result<usize, Stop> {
    let Some(mut stream) = read.open()? else { return Ok(0) };
    if excluded {
        return store_records(store, read, Vec::new(), stream.as_mut(), None, report);
    }
    let mut ahead = Ahead::read(stream.as_mut(), read.parser())?;
    let settled = ahead.ended || ahead.facts.complete();
    if !settled {
        ahead.records = Vec::new();
        while !ahead.facts.complete() {
            let Some(record) = next(stream.as_mut())? else { break };
            ahead.facts.learn(read.parser(), &record)?;
        }
    }
    let facts = ahead.facts;
    let exclusion =
        store.reader().exclusion(read.key.agent, facts.session_id.as_deref(), facts.cwd.as_deref())?;
    if let Some(dir) = exclusion {
        while next(stream.as_mut())?.is_some() {}
        report.files_read += 1;
        store.exclude_file(read.key, read.file.role, &stream.cursor(), facts.session_id.as_deref(), &dir)?;
        return Ok(0);
    }
    if settled {
        return store_records(store, read, ahead.records, stream.as_mut(), None, report);
    }
    drop(stream);
    let Some(mut again) = read.open()? else { return Ok(0) };
    store_records(store, read, Vec::new(), again.as_mut(), Some(&facts), report)
}

/// Stores `ahead` and then the rest of `stream`. With `learned`, what the records say of their
/// conversation must match what an earlier read of the file learned, or nothing is stored: the
/// file changed in between, and the next sync reads it again.
fn store_records(
    store: &mut Writer,
    read: &Read<'_>,
    ahead: Vec<String>,
    stream: &mut (dyn RecordStream + '_),
    learned: Option<&Facts>,
    report: &mut SyncReport,
) -> Result<usize, Stop> {
    let strip = guard(QuarantineReason::ReaderPanic, || read.adapter.reader.strip_version())?;
    let write = if stream.rewritten() || read.refresh { RecordsWrite::Replace } else { RecordsWrite::Append };
    let mut facts = Facts::default();
    let mut writer = store.write_records(read.key, read.file.role, write)?;
    let mut count = ahead.len();
    for record in ahead {
        writer.push(&record)?;
    }
    while let Some(record) = next(stream)? {
        if learned.is_some() {
            facts.learn(read.parser(), &record)?;
        }
        writer.push(&record)?;
        count += 1;
    }
    if learned.is_some_and(|learned| *learned != facts) {
        return Ok(0);
    }
    writer.finish(&stream.cursor(), strip)?;
    report.files_read += 1;
    if write == RecordsWrite::Replace {
        report.files_rewritten += 1;
    }
    report.records_added += count as u64;
    Ok(count)
}

fn next(stream: &mut (dyn RecordStream + '_)) -> Result<Option<String>, Stop> {
    guard(QuarantineReason::ReaderPanic, || stream.next_record())?.map_err(Stop::Read)
}

/// The first records of a file, held until they say which conversation it holds.
#[derive(Default)]
struct Ahead {
    records: Vec<String>,
    facts: Facts,
    /// The file has no more records.
    ended: bool,
}

impl Ahead {
    fn read(stream: &mut (dyn RecordStream + '_), parser: &dyn SourceParser) -> Result<Self, Stop> {
        let mut ahead = Self::default();
        let mut bytes = 0;
        while !ahead.facts.complete() && bytes <= LOOKAHEAD_BYTES {
            let Some(record) = next(stream)? else {
                ahead.ended = true;
                break;
            };
            ahead.facts.learn(parser, &record)?;
            bytes += record.len();
            ahead.records.push(record);
        }
        Ok(ahead)
    }
}

/// The conversation a file's records belong to and the working directory it ran in, from the
/// first records that say so.
#[derive(Debug, Default, PartialEq, Eq)]
struct Facts {
    session_id: Option<String>,
    cwd: Option<String>,
}

impl Facts {
    fn complete(&self) -> bool {
        self.session_id.is_some() && self.cwd.is_some()
    }

    fn learn(&mut self, parser: &dyn SourceParser, record: &str) -> Result<(), EngineError> {
        if self.complete() {
            return Ok(());
        }
        let parsed = guard(QuarantineReason::ParserPanic, || parser.parse(record))?;
        self.session_id = self.session_id.take().or(parsed.session_id);
        self.cwd = self.cwd.take().or(parsed.cwd);
        Ok(())
    }
}

#[cfg(test)]
mod tests;
