//! A sync pass reads the files it found newest first. It can give way to what waits for the writer
//! between files, and the next run takes it up where it stopped, so the files are found and the ones
//! read already are checked once however often the pass gives way.

use std::collections::{HashMap, HashSet};
use std::ops::ControlFlow;

use catch_domain::{AgentId, Millis, Observation, SyncStage};
use catch_source::DiscoveredFile;
use catch_store::{GroupScope, Writer};

use crate::source_titles::SessionTitles;
use crate::{BATCH_RECORDS, Engine, EngineError, ReadFailure, SyncProgress, SyncReport, now};

/// What waits for the writer while it syncs. A sync asks between files and between the index's
/// batches, and ends early for it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Waiting {
    Nothing,
    /// Changes the user made are queued. The sync ends only once it has written something, so
    /// changes made one after another cannot hold an import in place.
    Edits,
    /// The app is closing.
    Shutdown,
}

/// How a sync ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SyncPass {
    /// The pass went through every file it found; the report covers all of it, including what it
    /// read before it gave way, except `changed`, which says whether this run wrote anything: an
    /// interrupted run already announced what it wrote.
    Finished(SyncReport),
    /// It gave way to what was waiting. What it archived and indexed stays, and the next sync
    /// reads on from the file it stopped at; until then it skips what needs every file seen (the
    /// final grouping and cleanup, finding documents, recording which agents were read in full).
    /// `changed` says whether this run wrote anything, as [`SyncReport::changed`] does.
    Interrupted { changed: bool },
}

/// What a pass found and how far it got. The engine keeps it while the pass gives way; a change of
/// the sources, an excluded or included directory, an explicit retry and a repaired index drop it,
/// and the next sync starts over.
pub(crate) struct Pass {
    /// When it began listing files. A pass reads only the files it listed, so when it finishes it
    /// holds everything agents had written by then, not what they wrote while it ran or waited.
    began: Millis,
    files: Vec<(usize, DiscoveredFile)>,
    titles: Vec<SessionTitles>,
    /// The next file to read.
    next: usize,
    /// Records archived since a batch was last indexed and grouped.
    batch_records: usize,
    /// Files parsed again so far, as after a new parser version.
    reindexed: u32,
    /// Files that wait for their conversation to be parsed again, which catching up the index
    /// does not parse again in this pass.
    pub(crate) deferred: HashSet<i64>,
    pub(crate) report: SyncReport,
}

/// One run of a pass, until it ends or gives way.
pub(crate) struct Run<'a> {
    pub(crate) pass: Pass,
    /// The store's change count when this run began.
    written: u64,
    waiting: &'a mut dyn FnMut() -> Waiting,
}

impl Run<'_> {
    /// Whether the run ends before its next file or index batch.
    pub(crate) fn gives_way(&mut self, store: &Writer) -> bool {
        match (self.waiting)() {
            Waiting::Nothing => false,
            Waiting::Edits => store.total_changes() != self.written,
            Waiting::Shutdown => true,
        }
    }
}

impl Engine {
    pub(crate) fn sync_inner(
        &mut self,
        on_batch: &mut dyn FnMut(SyncProgress),
        waiting: &mut dyn FnMut() -> Waiting,
    ) -> Result<SyncPass, EngineError> {
        let written = self.store.total_changes();
        // Every run, a resumed one too, isolates what two crashes interrupted before it reads.
        self.isolate_crashed()?;
        let pass = match self.paused.take() {
            Some(pass) => pass,
            None => {
                // A new pass counts its own time: not the backups, documents and edits between
                // syncs. A pass taken up again goes on counting.
                let _ = self.steps.take_spent();
                self.begin_pass()?
            }
        };
        let mut run = Run { pass, written, waiting };
        if run.gives_way(&self.store) {
            return Ok(self.give_way(run));
        }
        // Each working directory is observed at most once per run, whatever the batches. A run
        // after edits observes again: they can change what a directory turns out to be.
        let mut seen = HashMap::new();
        // Finish committed input before taking more; decoding damage stops this sync.
        if self.catch_up_index(&mut run)?.is_break() {
            return Ok(self.give_way(run));
        }
        self.sync_session_titles(&run.pass.titles)?;
        if self.read_files(&mut run, &mut seen, on_batch)?.is_break()
            || self.catch_up_index(&mut run)?.is_break()
            || self.reindex(&mut run, &mut seen, on_batch)?.is_break()
        {
            return Ok(self.give_way(run));
        }
        // Once the archive is parsed again, the sessions its receipts name have their directories.
        self.store.purge_unindexed_input_receipts()?;
        // From here on the pass has seen every file, which what follows relies on.
        self.sync_session_titles(&run.pass.titles)?;
        // Once per sync, as it can wait for readers; an unfinished cleanup is tried again next time.
        self.steps.begin(SyncStage::Index, None);
        self.store.finish_purge()?;
        // A change to merges or placements that was interrupted is finished here.
        let scope = if self.store.reader().regroup_pending()? {
            GroupScope::All
        } else {
            GroupScope::NewAndUnresolved
        };
        self.group_projects(&mut seen, scope)?;
        // Observing a directory in a protected folder can move the user's decisions to another
        // project, which reaches conversations this pass did not cover.
        if scope != GroupScope::All && self.store.reader().regroup_pending()? {
            self.group_projects(&mut seen, GroupScope::All)?;
        }
        // Remotes are read on what grouping left; one learned places conversations in vanished
        // temporary directories in this same sync.
        if !self.archive_only && self.learn_remotes()? {
            self.group_projects(&mut seen, GroupScope::NewAndUnresolved)?;
        }
        self.steps.begin(SyncStage::Documents, None);
        if !self.archive_only {
            self.discover_documents()?;
            self.plan_document_index()?;
        }
        let mut report = run.pass.report;
        // Taken before the times below are stored: they change nothing the app lists.
        report.changed = self.store.total_changes() != run.written;
        let agents: Vec<AgentId> = self.adapters.iter().map(|adapter| adapter.id.clone()).collect();
        let began = run.pass.began;
        let complete = self.runs.record(&agents, &report, began);
        // A search in the CLI says when each agent was last read in full, and cannot ask the app
        // (ADR-0015 §5).
        if !self.archive_only {
            self.store.record_complete_reads(complete.into_iter().map(AgentId::as_str), began)?;
        }
        Ok(SyncPass::Finished(report))
    }

    /// Finds every adapter's files and the names agents keep outside them, then finishes excluding
    /// a directory if a crash cut it short; what is read later is checked against the exclusions
    /// before it is stored.
    fn begin_pass(&mut self) -> Result<Pass, EngineError> {
        let mut report = SyncReport::default();
        let began = now();
        let files = self.discover(&mut report);
        let titles = self.discover_session_titles(&mut report);
        self.purge_excluded()?;
        let deferred = HashSet::new();
        Ok(Pass { began, files, titles, next: 0, batch_records: 0, reindexed: 0, deferred, report })
    }

    /// Every adapter's files, newest first; a file without a known time comes last. What could
    /// not be listed goes into `report`.
    fn discover(&self, report: &mut SyncReport) -> Vec<(usize, DiscoveredFile)> {
        let mut files: Vec<(usize, DiscoveredFile)> = Vec::new();
        for (index, adapter) in self.adapters.iter().enumerate() {
            self.steps.begin(SyncStage::Discover, Some(adapter.id.as_str()));
            let discovery = adapter.reader.discover();
            for (path, err) in discovery.failures {
                let agent = adapter.id.clone();
                report.failures.push(ReadFailure {
                    agent,
                    logical_path: path.clone(),
                    path,
                    problem: catch_domain::ReadProblem::System { detail: catch_domain::SystemText::of(&err) },
                    permission_denied: err.kind() == std::io::ErrorKind::PermissionDenied,
                });
            }
            files.extend(discovery.files.into_iter().map(|file| (index, file)));
        }
        files.sort_by_key(|(_, file)| std::cmp::Reverse(file.modified));
        report.files_seen = u32::try_from(files.len()).unwrap_or(u32::MAX);
        files
    }

    /// Reads the pass's files from the next one on. When a batch of records is archived and files
    /// remain, it is indexed and grouped before reading goes on, and `on_batch` hears how far the
    /// pass got. Breaks between files when the run gives way to what waits.
    fn read_files(
        &mut self,
        run: &mut Run<'_>,
        seen: &mut HashMap<String, Observation>,
        on_batch: &mut dyn FnMut(SyncProgress),
    ) -> Result<ControlFlow<()>, EngineError> {
        let files_total = run.pass.report.files_seen;
        while run.pass.next < run.pass.files.len() {
            if run.gives_way(&self.store) {
                return Ok(ControlFlow::Break(()));
            }
            let (index, file) = &run.pass.files[run.pass.next];
            run.pass.batch_records += self.read_file(*index, file, &mut run.pass.report)?;
            run.pass.next += 1;
            let done = u32::try_from(run.pass.next).unwrap_or(u32::MAX);
            if run.pass.batch_records >= BATCH_RECORDS && done < files_total {
                if self.catch_up_index(run)?.is_break() {
                    return Ok(ControlFlow::Break(()));
                }
                self.sync_session_titles(&run.pass.titles)?;
                self.group_projects(seen, GroupScope::New)?;
                on_batch(SyncProgress::Reading { done, total: files_total });
                run.pass.batch_records = 0;
            }
        }
        Ok(ControlFlow::Continue(()))
    }

    /// Indexes what the read files left: what is parsed again from the archive, as after a new
    /// parser version, which on a long history takes long, and the later files of its
    /// conversations, which waited for it. Until each is done, its conversation shows as the
    /// earlier parse left it. The most recent conversations go first. More than a batch of
    /// records to parse shows its progress from the start, which also shows what reading added,
    /// and after each batch; less ends soon, and the sync's end shows it. Breaks between files when
    /// the run gives way to what waits.
    fn reindex(
        &mut self,
        run: &mut Run<'_>,
        seen: &mut HashMap<String, Observation>,
        on_batch: &mut dyn FnMut(SyncProgress),
    ) -> Result<ControlFlow<()>, EngineError> {
        let pending = self.store.reader().pending_index_work()?;
        // Isolated files are only reported: they count in neither the progress nor what is left.
        let (mut parsed, mut count, mut left) = (Vec::with_capacity(pending.len()), 0u32, 0u64);
        for work in &pending {
            let parses = !self.isolated_in_archive(work)?;
            if parses {
                count = count.saturating_add(1);
                left += work.record_count.saturating_sub(work.from_seq);
            }
            parsed.push(parses);
        }
        let total = run.pass.reindexed.saturating_add(count);
        if left > BATCH_RECORDS as u64 {
            self.show_reindexed(run, seen, on_batch, total)?;
        }
        let mut records = 0;
        for (index, work) in pending.iter().enumerate() {
            if run.gives_way(&self.store) {
                return Ok(ControlFlow::Break(()));
            }
            records += self.index_file(run, work, false)?;
            if parsed[index] {
                run.pass.reindexed += 1;
            }
            if records >= BATCH_RECORDS as u64 && index + 1 < pending.len() {
                self.show_reindexed(run, seen, on_batch, total)?;
                records = 0;
            }
        }
        Ok(ControlFlow::Continue(()))
    }

    /// Groups what is indexed so far and tells `on_batch` how far parsing again got.
    fn show_reindexed(
        &mut self,
        run: &Run<'_>,
        seen: &mut HashMap<String, Observation>,
        on_batch: &mut dyn FnMut(SyncProgress),
        total: u32,
    ) -> Result<(), EngineError> {
        self.sync_session_titles(&run.pass.titles)?;
        self.group_projects(seen, GroupScope::New)?;
        on_batch(SyncProgress::Reindexing { done: run.pass.reindexed, total });
        Ok(())
    }

    /// Keeps the pass for the next sync to take up.
    fn give_way(&mut self, run: Run<'_>) -> SyncPass {
        let changed = self.store.total_changes() != run.written;
        self.paused = Some(run.pass);
        SyncPass::Interrupted { changed }
    }
}
