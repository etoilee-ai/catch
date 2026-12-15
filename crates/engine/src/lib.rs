//! Use cases over the source traits and the store. `sync` reads what agents appended, archives
//! it unless it ran in an excluded directory, brings the index up to date and groups sessions
//! into projects.

pub mod agent_skill;
pub mod answers;
pub mod attention;
pub mod background_archive;
mod backup;
pub use backup::recover;
mod breadcrumb;
pub mod context;
pub mod conversation_messages;
pub mod conversation_search;
mod document_discovery;
#[cfg(test)]
mod document_discovery_tests;
mod document_index;
mod edits;
pub mod file_history;
pub mod folders;
pub mod health;
pub mod history;
mod input_receipts;
pub mod instance;
pub mod markdown_library;
pub mod open;
pub mod preview;
pub mod project;
mod project_history;
mod project_observations;
mod project_probe;
pub mod prompts;
mod quarantine;
mod read;
mod read_models;
pub mod reads;
mod recovery;
#[cfg(test)]
mod recovery_tests;
#[cfg(test)]
mod reindex_tests;
pub mod resume;
pub mod runtime_log;
mod scratch;
mod source_titles;
mod steps;
mod sync_pass;
pub mod terminal_command;
#[cfg(test)]
mod test_support;
#[cfg(test)]
mod ui_contract;
mod watch;
pub mod writer;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use catch_domain::{AgentId, HostEnv, Observation, ObservationStatus, ProjectAssignment, SyncStage};
use catch_source::SourceAdapter;
use catch_store::{GroupScope, Reader, StoreError, Writer};

pub use edits::conversations_under;
pub use read_models::{artifact, overview, search};
pub use watch::{SourceWatch, WatchError};

use crate::health::SyncRuns;
pub(crate) use sync_pass::{Run, SyncPass, Waiting};

/// An import shows what it read once it archived this many records and more files remain, so
/// the newest conversations appear while older ones are still being read (PRD FR-04). Parsing the
/// archive again shows its progress after as many records too.
const BATCH_RECORDS: usize = 2_000;

#[derive(Debug, thiserror::Error)]
pub enum EngineError {
    #[error("{0}")]
    Store(#[from] StoreError),
    #[error("{agent} has no conversation {session_id}")]
    UnknownSession { agent: String, session_id: String },
    #[error("unclassified conversations are not a project")]
    NotAProject,
    #[error("a project cannot be merged into itself")]
    MergeIntoItself,
    #[error(transparent)]
    SourceDirectory(#[from] catch_domain::SourceDirectoryIssue),
    #[error("source processing failed: {0:?}")]
    SourceFault(catch_store::QuarantineReason),
}

impl EngineError {
    /// Returns the store failure or the facts for a localizable engine issue.
    pub fn issue(&self) -> Result<catch_domain::EngineIssue, &StoreError> {
        use catch_domain::EngineIssue;
        Ok(match self {
            Self::Store(error) => return Err(error),
            Self::UnknownSession { agent, session_id } => {
                EngineIssue::UnknownSession { agent: agent.clone(), session_id: session_id.clone() }
            }
            Self::NotAProject => EngineIssue::NotAProject,
            Self::MergeIntoItself => EngineIssue::MergeIntoItself,
            Self::SourceDirectory(reason) => EngineIssue::SourceDirectory { reason: reason.clone() },
            Self::SourceFault(reason) => EngineIssue::SourceFault { reason: *reason },
        })
    }

    /// Whether the engine stops writing over it; see [`StoreError::is_terminal`].
    pub fn is_terminal(&self) -> bool {
        matches!(self, Self::Store(error) if error.is_terminal())
    }
}

/// A source file or directory that could not be read; the sync continues without it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReadFailure {
    pub agent: AgentId,
    /// Stable archive key, independent of the current on-disk encoding or location.
    pub logical_path: PathBuf,
    pub path: PathBuf,
    pub problem: catch_domain::ReadProblem,
    pub permission_denied: bool,
}

impl ReadFailure {
    /// Catch set the file aside until it is fixed or the user retries.
    pub fn isolated(&self) -> bool {
        matches!(self.problem, catch_domain::ReadProblem::Isolated { .. })
    }

    /// Why it was not read, for English text such as diagnostics and the command line.
    pub fn why(&self) -> String {
        match &self.problem {
            catch_domain::ReadProblem::System { detail } => detail.to_string(),
            catch_domain::ReadProblem::Isolated { reason } => format!("isolated ({reason:?})"),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SyncReport {
    pub files_seen: u32,
    pub files_read: u32,
    pub files_rewritten: u32,
    pub records_added: u64,
    pub failures: Vec<ReadFailure>,
    /// Whether the sync wrote anything, so what was read before it may be out of date.
    pub changed: bool,
}

/// How far a sync got.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncProgress {
    /// `done` of the `total` files the sync found are read.
    Reading { done: u32, total: u32 },
    /// The files are read, and `done` of `total` archived files are parsed again, as after a new
    /// parser version.
    Reindexing { done: u32, total: u32 },
}

pub struct Engine {
    // Sync tracks changed rows. Edits outside sync invalidate only when they
    // affect membership, grouping, rendered content or the library itself.
    markdown_current: bool,
    pending_guide: Option<PathBuf>,
    skills: Option<agent_skill::Profile>,
    archive_only: bool,
    store: Writer,
    adapters: Arc<[SourceAdapter]>,
    host: HostEnv,
    runs: SyncRuns,
    damaged_archive: Option<PathBuf>,
    restart_required: bool,
    document_discovery: document_discovery::Discovery,
    document_index: document_index::Indexer,
    /// The step this engine is on, which the writer's timer watches for one that runs long.
    steps: Arc<steps::Steps>,
    /// A pass that gave way to the writer's other work, which the next sync takes up.
    paused: Option<sync_pass::Pass>,
    breadcrumbs: Arc<breadcrumb::Breadcrumbs>,
    project_probes: project_probe::Probes,
    /// Read when a conversation in a vanished temporary directory needs it; saving an
    /// observation drops it.
    remote_roots: Option<scratch::RemoteRoots>,
    /// Repositories read for their remote in this run, which give way to the others.
    remote_tried: std::collections::HashSet<String>,
}

/// The operations a user edit may perform after the writer admitted it.
///
/// ```compile_fail
/// fn bypass_fence(engine: &mut catch_engine::Engine) {
///     engine.edit(|edit| edit.finish_first_run()).unwrap();
/// }
/// ```
pub struct Edit<'a> {
    engine: &'a mut Engine,
}

impl std::fmt::Debug for Engine {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Engine").field("adapters", &self.adapters).finish_non_exhaustive()
    }
}

impl Engine {
    pub fn new(store: Writer, adapters: Vec<SourceAdapter>, host: HostEnv) -> Self {
        let breadcrumbs = Arc::new(breadcrumb::Breadcrumbs::open(store.data_dir()));
        Self::with_breadcrumbs(store, adapters, host, breadcrumbs)
    }

    /// An engine that writes its breadcrumbs to lanes it shares with the engines before and after
    /// it, as the app's writer opens them.
    pub(crate) fn with_breadcrumbs(
        store: Writer,
        adapters: Vec<SourceAdapter>,
        host: HostEnv,
        breadcrumbs: Arc<breadcrumb::Breadcrumbs>,
    ) -> Self {
        Self {
            markdown_current: false,
            pending_guide: None,
            skills: None,
            archive_only: false,
            store,
            adapters: adapters.into(),
            host,
            runs: SyncRuns::default(),
            damaged_archive: None,
            restart_required: false,
            document_discovery: document_discovery::Discovery::default(),
            document_index: document_index::Indexer::default(),
            steps: Arc::default(),
            paused: None,
            breadcrumbs,
            project_probes: project_probe::Probes::default(),
            remote_roots: None,
            remote_tried: Default::default(),
        }
    }

    /// The sync thread swaps the readers together with their watcher after a source edit. A pass
    /// that gave way found files of the readers before, so the next sync starts over.
    pub fn set_adapters(&mut self, adapters: Arc<[SourceAdapter]>) {
        self.adapters = adapters;
        self.paused = None;
    }

    /// Scheduled collection defers project and document filesystem reads to the desktop.
    pub fn archive_only(&mut self) {
        self.archive_only = true;
    }

    /// Marks intentional process exit even when a synchronous read has not returned. The caller
    /// must separately stop admitting work; this handle neither waits for nor owns the writer.
    pub fn quit_handle(&self) -> impl Fn() + Send + Sync + 'static {
        let breadcrumbs = Arc::clone(&self.breadcrumbs);
        move || breadcrumbs.quit()
    }

    pub fn reader(&self) -> &Reader {
        self.store.reader()
    }

    /// Watches every adapter's files; `on_change` runs once a burst of changes has settled.
    /// Refresh the watch after each sync, so it follows directories the agents create and tries
    /// again what could not be watched; its `problem` says what that was.
    pub fn watch(&self, on_change: impl Fn() + Send + 'static) -> SourceWatch {
        SourceWatch::start(
            self.adapters
                .iter()
                .flat_map(|a| a.reader.watch_roots().into_iter().chain(a.reader.watch_files()))
                .collect(),
            on_change,
        )
    }

    /// The syncs' outcomes so far, per agent.
    pub fn runs(&self) -> &SyncRuns {
        &self.runs
    }

    pub fn sync(&mut self) -> Result<SyncReport, EngineError> {
        self.sync_with(|_| {})
    }

    /// Deletes what the archive and the index hold of conversations in excluded directories.
    /// The list in `settings.db` is the authority, so this finishes a deletion a crash
    /// interrupted.
    fn purge_excluded(&mut self) -> Result<(), EngineError> {
        self.steps.begin(SyncStage::Index, None);
        for dir in self.store.reader().excluded_dirs()? {
            self.store.purge_under(&dir)?;
            self.remote_roots = None;
        }
        Ok(())
    }

    /// Groups the sessions `scope` covers by their working directory's observation. The user's
    /// overrides win over what was found, and all assignments are written in one transaction.
    /// They are read once every directory is observed, as observing one in a protected folder can
    /// move the user's decisions to the project it turns out to be in.
    fn group_projects(
        &mut self,
        seen: &mut HashMap<String, Observation>,
        scope: GroupScope,
    ) -> Result<(), EngineError> {
        if self.archive_only {
            return Ok(());
        }
        if scope == GroupScope::All {
            self.markdown_current = false;
        }
        self.steps.begin(SyncStage::Group, None);
        let markers = catch_source::project_markers(&self.adapters);
        let found = self.store.reader().sessions_to_group(scope)?;
        // A conversation without a working directory has nothing to observe, but the user can
        // still place it by hand.
        let reading =
            self.observe_directories(seen, found.iter().filter_map(|session| session.cwd.as_ref()))?;
        // A later directory read can complete shared facts for an earlier missing sibling.
        let unresolved: std::collections::HashSet<_> = found
            .iter()
            .filter_map(|session| session.cwd.as_ref())
            .filter(|cwd| seen.get(*cwd).is_some_and(|seen| seen.status != ObservationStatus::Resolved))
            .collect();
        for cwd in unresolved {
            if let Some(stored) = self.store.reader().observation(cwd)? {
                seen.insert(cwd.clone(), stored);
            }
        }
        if scope != GroupScope::New {
            self.restore_historical_projects(&found, seen, &markers)?;
        }
        self.reconcile_project_decisions()?;
        let overrides = self.store.reader().project_overrides()?;
        let mut stranded = Vec::new();
        let mut assignments: Vec<_> = found
            .into_iter()
            .enumerate()
            .map(|(index, session)| {
                let observation = session.cwd.as_ref().and_then(|cwd| seen.get(cwd));
                let found = match (observation, session.cwd.as_deref()) {
                    (Some(seen), _) => project::resolve(seen, &self.host, &markers),
                    // Its directory is still being read for the first time.
                    (None, Some(cwd)) => project::resolve_unobserved(cwd, &self.host),
                    (None, None) => ProjectAssignment::Unclassified,
                };
                let retained =
                    project_history::retained_root(&session, observation, &overrides, &self.host, &markers);
                let found = match (found, retained) {
                    (ProjectAssignment::Pending, Some(root)) => ProjectAssignment::Project { root },
                    (found, _) => found,
                };
                let assignment = project::overridden(found, &overrides, &session.agent, &session.session_id);
                if assignment == ProjectAssignment::Pending
                    && observation.is_some_and(|seen| scratch::scratch(seen, &self.host))
                {
                    let (repository_url, forked_from) = (session.repository_url, session.forked_from);
                    stranded.push(scratch::Stranded { index, repository_url, forked_from });
                }
                (session.agent, session.session_id, assignment)
            })
            .collect();
        if !stranded.is_empty() {
            self.place_stranded(&mut assignments, stranded, &overrides, &markers)?;
        }
        self.store.set_projects(&assignments)?;
        if scope != GroupScope::New {
            self.store.finish_observation_grouping(&seen.keys().cloned().collect::<Vec<_>>())?;
        }
        // A directory still being read leaves its conversations pending until a later pass.
        self.store.defer_observation_grouping(&reading)?;
        if scope == GroupScope::All {
            self.store.regrouped()?;
        }
        Ok(())
    }
}

fn now() -> i64 {
    catch_domain::clock::now()
}

#[cfg(test)]
mod tests;
