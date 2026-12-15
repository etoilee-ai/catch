//! Catch only adapter failures; storage and global IO errors must stop the sync normally.

use std::ops::ControlFlow;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};

use catch_domain::{ParsedRecord, SyncStage};
use catch_source::{DiscoveredFile, SourceAdapter};
use catch_store::{FileKey, FileState, IndexFacts, IndexWork, QuarantineReason, QuarantineStage};

use crate::breadcrumb::Work;
use crate::{Engine, EngineError, ReadFailure, Run, SyncReport, prompts, read};

pub(crate) fn adapter<T>(reason: QuarantineReason, run: impl FnOnce() -> T) -> Result<T, EngineError> {
    catch_unwind(AssertUnwindSafe(run)).map_err(|_| EngineError::SourceFault(reason))
}

#[cfg(test)]
mod tests;

fn resolved_path(source: &SourceAdapter, path: &Path) -> PathBuf {
    // This is diagnostic lookup, not permission to isolate another failure. The stable path
    // remains useful when resolution fails or the source no longer exists.
    adapter(QuarantineReason::ReaderPanic, || {
        let resolved = source.reader.source_path(path)?;
        // A reader can name its preferred compressed variant even when both forms are gone.
        source.reader.source_exists(&resolved).map(|exists| exists.then_some(resolved))
    })
    .ok()
    .and_then(Result::ok)
    .flatten()
    .unwrap_or_else(|| path.to_owned())
}

fn failure(report: &mut SyncReport, source: &SourceAdapter, path: &Path, reason: QuarantineReason) {
    if report
        .failures
        .iter()
        .any(|failure| failure.isolated() && failure.agent == source.id && failure.logical_path == path)
    {
        return;
    }
    report.failures.push(ReadFailure {
        agent: source.id.clone(),
        logical_path: path.to_owned(),
        path: resolved_path(source, path),
        permission_denied: false,
        problem: catch_domain::ReadProblem::Isolated { reason },
    });
}

impl Engine {
    pub fn retry_quarantined_files(&mut self) -> Result<(), EngineError> {
        self.fence()?;
        // Files a paused pass read already are retried too.
        self.paused = None;
        Ok(self.store.retry_quarantined_files()?)
    }

    pub(crate) fn read_file(
        &mut self,
        index: usize,
        file: &DiscoveredFile,
        report: &mut SyncReport,
    ) -> Result<usize, EngineError> {
        let adapter = &self.adapters[index];
        self.steps.begin(SyncStage::Read, Some(adapter.id.as_str()));
        let path = file.path.to_string_lossy();
        let key = FileKey { agent: adapter.id.as_str(), path: &path };
        // Inclusion forgets this row and starts again. Until then no excluded content needs
        // reading, and its damaged source must not create another diagnostic after purging.
        let state = self.store.reader().file(key)?;
        if state.as_ref().is_some_and(|state| state.excluded) {
            return Ok(0);
        }
        // Use one discovery observation: a post-failure stat could describe bytes that arrived
        // after the failed read. Size detects growth within a filesystem's timestamp tick.
        let generation = format!("{:?}:{:?}", file.modified, file.size);
        let start = read_start(state.as_ref(), file);
        // Other failures end no process, so reading a changed file again costs at most a failure.
        let isolated_as = |reason| if reason == QuarantineReason::Crashed { &start } else { &generation };
        let quarantined = self.store.reader().file_quarantine(key, QuarantineStage::Source)?;
        if let Some(previous) = &quarantined
            && previous.generation == *isolated_as(previous.reason)
        {
            failure(report, adapter, &file.path, previous.reason);
            return Ok(0);
        }
        let begin = || {
            let (agent, path) = (key.agent.to_owned(), key.path.to_owned());
            self.breadcrumbs.sync.begin(Work::Source { agent, path, generation: start.clone() })
        };
        match read::file(&mut self.store, adapter, file, report, begin) {
            Ok(count) => {
                if quarantined.is_some() {
                    self.store.clear_file_quarantine(key, QuarantineStage::Source)?;
                }
                Ok(count)
            }
            Err(EngineError::SourceFault(reason)) => {
                self.store.quarantine_file(key, QuarantineStage::Source, &generation, reason)?;
                failure(report, adapter, &file.path, reason);
                Ok(0)
            }
            Err(error) => Err(error),
        }
    }

    /// Indexes what the archive took that the index lacks: the archive write is the commit point
    /// and the index catches up (ADR-0001 §3). Files to be parsed again, as after a new parser
    /// version, wait for [`Engine::reindex`] after the files are read, with the later files of
    /// their conversations, so that new input does not wait for a whole history to be parsed.
    /// The pass can give way between files: each file's records are indexed in a transaction of
    /// their own, and the next pass indexes the rest.
    pub(crate) fn catch_up_index(&mut self, run: &mut Run<'_>) -> Result<ControlFlow<()>, EngineError> {
        self.steps.begin(SyncStage::Index, None);
        self.store.reconcile_input_receipts()?;
        for source in self.adapters.iter() {
            self.store.reparse_on_parser_change(source.id.as_str(), source.parser.parse_version())?;
        }
        let pending = self.store.reader().pending_index_work()?;
        let reparsing = pending.iter().any(|work| work.reparse);
        for work in pending.iter().filter(|work| !work.reparse) {
            if run.gives_way(&self.store) {
                return Ok(ControlFlow::Break(()));
            }
            if !run.pass.deferred.contains(&work.file_id) {
                self.index_file(run, work, reparsing)?;
            }
        }
        Ok(ControlFlow::Continue(()))
    }

    /// Indexes one file's archived records; how many it indexed. The archive keeps the offending
    /// records intact. Appending to the same version cannot fix an earlier parser failure; a
    /// rewrite, a new parser version or the user's explicit retry can retry parsing. With
    /// `after_reparse`, a file whose conversation has a file waiting to be parsed again waits too,
    /// and the pass does not parse it again until [`Engine::reindex`] indexes it.
    pub(crate) fn index_file(
        &mut self,
        run: &mut Run<'_>,
        work: &IndexWork,
        after_reparse: bool,
    ) -> Result<u64, EngineError> {
        self.steps.begin(SyncStage::Index, Some(&work.agent));
        let Some(source) = self.adapters.iter().find(|a| a.id.as_str() == work.agent) else { return Ok(0) };
        let key = FileKey { agent: &work.agent, path: &work.path };
        let generation = archive_generation(source, work);
        let quarantined = self.store.reader().file_quarantine(key, QuarantineStage::Archive)?;
        if let Some(previous) = &quarantined
            && previous.generation == generation
        {
            failure(&mut run.pass.report, source, Path::new(&work.path), previous.reason);
            return Ok(0);
        }
        // A file whose conversation the index knows waits without being parsed.
        if after_reparse && self.waits_for_reparse(&work.agent, work.session_id.as_deref())? {
            run.pass.deferred.insert(work.file_id);
            return Ok(0);
        }
        let _working = self.breadcrumbs.sync.begin(Work::Archive {
            agent: work.agent.clone(),
            path: work.path.clone(),
            generation: generation.clone(),
        });
        // Each record is parsed twice, once to learn what the run of records decides and once
        // to index it, so that neither the records nor their events are held together.
        let indexed = match learn(self.store.reader(), source, work) {
            Ok((facts, redacted)) => {
                if after_reparse
                    && work.session_id.is_none()
                    && self.waits_for_reparse(&work.agent, facts.session_id.as_deref())?
                {
                    run.pass.deferred.insert(work.file_id);
                    return Ok(0);
                }
                self.store.redact_archived_records(work.file_id, work.version, &redacted)?;
                self.store
                    .index_archive(work, &facts, |record| parse(source, record).map(|(parsed, _)| parsed))
                    .map(|()| facts.next_seq - work.from_seq)
            }
            Err(error) => Err(error),
        };
        let records = match indexed {
            Ok(records) => records,
            Err(EngineError::SourceFault(reason)) => {
                self.store.quarantine_file(key, QuarantineStage::Archive, &generation, reason)?;
                failure(&mut run.pass.report, source, Path::new(&work.path), reason);
                return Ok(0);
            }
            Err(error) => return Err(error),
        };
        if quarantined.is_some() {
            self.store.clear_file_quarantine(key, QuarantineStage::Archive)?;
            // The source may have been rewritten later in this sync, after the earlier
            // catch-up reported the old quarantined version.
            run.pass.report.failures.retain(|failure| {
                !failure.isolated()
                    || failure.agent != source.id
                    || failure.logical_path != Path::new(&work.path)
            });
        }
        Ok(records)
    }

    /// Whether a file of `session` waits to be parsed again, which its later files wait for.
    fn waits_for_reparse(&self, agent: &str, session: Option<&str>) -> Result<bool, EngineError> {
        match session {
            Some(session) => Ok(self.store.reader().reparse_pending(agent, session)?),
            None => Ok(false),
        }
    }

    /// Whether indexing skips `work` as isolated under this parser version, which only a parser
    /// change, a rewrite or the user's retry ends.
    pub(crate) fn isolated_in_archive(&self, work: &IndexWork) -> Result<bool, EngineError> {
        let Some(source) = self.adapters.iter().find(|a| a.id.as_str() == work.agent) else {
            return Ok(true);
        };
        let key = FileKey { agent: &work.agent, path: &work.path };
        let quarantined = self.store.reader().file_quarantine(key, QuarantineStage::Archive)?;
        Ok(quarantined.is_some_and(|previous| previous.generation == archive_generation(source, work)))
    }
}

/// What an archive quarantine of `work` holds for: its version under this parser, as a new parser
/// version may parse what an older one could not.
fn archive_generation(source: &SourceAdapter, work: &IndexWork) -> String {
    format!("{}:{}", work.version, source.parser.parse_version())
}

/// Where a read of `file` starts, as the archive's state of it says: at its cursor in the version
/// the archive holds, or at the beginning of a file the archive has not read or that is now shorter
/// than that cursor, which the reader takes for a rewrite. Appending leaves it as it was. A read is
/// one transaction, so a read that ends the process leaves the cursor where it was, and every
/// launch would go over the same bytes again however much the agent appends. A read that ended the
/// process is therefore counted and isolated by where it starts, not by the file's size and time.
/// Only the user's retry, or a rewrite that leaves the file shorter than the cursor, lets it run
/// again: telling any other rewrite means reading the file, the code that ended the process. A
/// compressed file's cursor counts decoded bytes, which its size on disk cannot be compared with.
fn read_start(state: Option<&FileState>, file: &DiscoveredFile) -> String {
    let Some(state) = state else { return "0:0".to_owned() };
    let cursor = &state.cursor;
    let rewritten = !cursor.compressed && file.size.is_some_and(|size| size < cursor.offset);
    format!("{}:{}", state.version, if rewritten { 0 } else { cursor.offset })
}

/// What the archived records `work` indexes say as a whole, and the records whose archived form
/// the parser redacts, read one at a time.
fn learn(
    reader: &catch_store::Reader,
    source: &SourceAdapter,
    work: &IndexWork,
) -> Result<(IndexFacts, Vec<(u64, String)>), EngineError> {
    let mut facts = IndexFacts::new(work);
    let mut redacted = Vec::new();
    reader.each_record(work.file_id, work.version, work.from_seq, |seq, record| {
        let (parsed, replacement) = parse(source, record)?;
        facts.prompt_aliases.extend(prompts::choice_alias(&parsed));
        facts.learn(seq, &parsed);
        redacted.extend(replacement.map(|replacement| (seq, replacement)));
        Ok::<_, EngineError>(())
    })?;
    Ok((facts, redacted))
}

/// Parses an archived record, from its redacted form when the parser redacts it, which is returned
/// too. A parser panic quarantines the file.
fn parse(source: &SourceAdapter, record: &str) -> Result<(ParsedRecord, Option<String>), EngineError> {
    adapter(QuarantineReason::ParserPanic, || match source.parser.redact_archived(record) {
        Some(replacement) => (source.parser.parse(&replacement), Some(replacement)),
        None => (source.parser.parse(record), None),
    })
}
