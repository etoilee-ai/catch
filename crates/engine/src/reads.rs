//! Shared UI read use cases. A request captures sync state before a transport schedules work;
//! an empty answer is established only by a sync that already finished at that point.

use std::path::Path;
use std::sync::Arc;

use catch_domain::{
    AgentInfo, Artifact, AttentionItem, ChatRun, ChatSnapshot, ContextText, ConversationMatches, HostEnv,
    Language, Millis, MyPrompts, ProjectActivity, ProjectChanges, ProjectOverview, ProjectPurpose,
    ProjectSummary, SearchResults, SessionActivity, SessionPage, SessionSummary, SyncState,
};
use catch_store::Reader;

use crate::answers::{list_after_sync, search_after_sync};
use crate::history::HistoryCache;
use crate::search::Search;
use crate::writer::BackgroundWriter;
use crate::{EngineError, artifact, attention, folders, overview};

pub(crate) mod artifact_changes;
mod error;
mod library;
mod sources;
pub use error::ReadError;

/// Immutable resources shared by read requests, so store-only reads clone only an Arc.
pub struct ReadContext {
    writer: Arc<BackgroundWriter>,
    host: HostEnv,
    search: Arc<Search>,
    history: Arc<HistoryCache>,
    instruction_files: Arc<[&'static str]>,
}

impl ReadContext {
    pub fn new(
        writer: Arc<BackgroundWriter>,
        host: HostEnv,
        search: Arc<Search>,
        instruction_files: Arc<[&'static str]>,
        history: Arc<HistoryCache>,
    ) -> Self {
        Self { writer, host, search, instruction_files, history }
    }

    /// Capture before scheduling work; a sync that completes while queued cannot establish
    /// that this request's empty answer is authoritative.
    pub fn request(self: &Arc<Self>) -> Reads {
        Reads { context: Arc::clone(self), state: self.writer.state() }
    }
}

/// One read request, including the state observed before its blocking task is scheduled.
pub struct Reads {
    context: Arc<ReadContext>,
    state: SyncState,
}

impl Reads {
    pub fn first_run_done(&self) -> Result<bool, ReadError> {
        match self.context.writer.read(Reader::first_run_done) {
            Err(catch_store::StoreError::Missing(_)) => Ok(false),
            done => Ok(done?),
        }
    }

    pub fn list_projects(&self) -> Result<Vec<ProjectSummary>, ReadError> {
        list_after_sync(
            self.context.writer.read(Reader::projects).map_err(ReadError::from),
            self.state.clone(),
        )
    }

    pub fn hidden_projects(&self) -> Result<Vec<ProjectSummary>, ReadError> {
        Ok(self.context.writer.read(Reader::hidden_projects)?)
    }

    pub fn project_changes(&self) -> Result<Vec<ProjectChanges>, ReadError> {
        Ok(self.context.writer.read(Reader::project_changes)?)
    }

    pub fn excluded_dirs(&self) -> Result<Vec<String>, ReadError> {
        Ok(self.context.writer.read(Reader::excluded_dirs)?)
    }

    pub fn list_sessions(
        &self,
        project: Option<&str>,
        agent: Option<&str>,
        archived: bool,
        limit: u32,
    ) -> Result<SessionPage, ReadError> {
        Ok(self.context.writer.read(|reader| reader.sessions(project, agent, archived, limit))?)
    }

    pub fn placed_sessions(&self, project: &str) -> Result<Vec<SessionSummary>, ReadError> {
        Ok(self.context.writer.read(|reader| reader.placed_by_hand(project))?)
    }

    pub fn project_overview(&self, project: &str) -> Result<ProjectOverview, ReadError> {
        Ok(self.context.writer.read(|reader| {
            overview::project_overview(reader, &self.context.host, project, &self.context.instruction_files)
        })?)
    }

    /// The protected folders that hold projects or files agents wrote, with what macOS answered.
    pub fn folder_access(&self) -> Result<Vec<catch_domain::FolderAccess>, ReadError> {
        Ok(self.context.writer.read(|reader| {
            folders::folder_access(reader, &self.context.host, &self.context.instruction_files)
        })?)
    }

    pub fn project_purposes(&self, projects: &[String]) -> Result<Vec<Option<ProjectPurpose>>, ReadError> {
        Ok(self
            .context
            .writer
            .read(|reader| overview::project_purposes(reader, &self.context.host, projects))?)
    }

    /// Record open authorization while the reader is open, even if an empty listing cannot yet
    /// be presented as empty. A transport without file actions supplies an empty callback.
    pub fn list_artifacts(
        &self,
        project: Option<&str>,
        listed: impl FnOnce(&[Artifact]),
    ) -> Result<Vec<Artifact>, ReadError> {
        let artifacts = self
            .context
            .writer
            .read(|reader| {
                let artifacts = artifact::artifacts(
                    reader,
                    &self.context.host,
                    project,
                    &self.context.instruction_files,
                )?;
                listed(&artifacts);
                Ok::<_, EngineError>(artifacts)
            })
            .map_err(ReadError::from);
        list_after_sync(artifacts, self.state.clone())
    }

    /// Recorded writes only: no project files or source transcripts are opened.
    pub fn artifact_history(&self, path: &str) -> Result<catch_domain::ArtifactHistory, ReadError> {
        let found =
            self.context.writer.read(|reader| catch_query::artifact_history::artifact_history(reader, path));
        search_after_sync(found.map_err(ReadError::from), self.state.clone(), |history| {
            history.writes.is_empty()
        })
    }

    /// Read only after the user opens history. No session path comes from the caller.
    pub fn artifact_changes(&self, path: &str) -> Result<Vec<catch_domain::ArtifactChange>, ReadError> {
        let recent =
            self.context.writer.read(|reader| catch_query::artifact_history::recent_writes(reader, path))?;
        Ok(artifact_changes::previews(&self.context.writer.adapters(), recent))
    }

    pub fn search(&self, query: &str) -> Result<SearchResults, ReadError> {
        self.search_with_bodies(query, false)
    }

    pub fn search_with_bodies(&self, query: &str, bodies: bool) -> Result<SearchResults, ReadError> {
        let found = self
            .context
            .writer
            .read(|reader| self.context.search.find_with_bodies(reader, &self.context.host, query, bodies));
        search_after_sync(found.map_err(ReadError::from), self.state.clone(), SearchResults::is_empty)
    }

    pub fn search_artifacts(&self, query: &str) -> Result<Vec<catch_domain::ArtifactHit>, ReadError> {
        let found = self
            .context
            .writer
            .read(|reader| self.context.search.all_artifacts(reader, &self.context.host, query));
        search_after_sync(found.map_err(ReadError::from), self.state.clone(), Vec::is_empty)
    }

    pub fn search_conversations(&self, query: &str) -> Result<Vec<ConversationMatches>, ReadError> {
        let adapters = self.context.writer.adapters();
        let found =
            self.context.writer.read(|reader| catch_query::search::conversations(&adapters, reader, query));
        search_after_sync(found.map_err(ReadError::from), self.state.clone(), Vec::is_empty)
    }

    pub fn session_activity(
        &self,
        since: f64,
        until: f64,
        project: Option<&str>,
    ) -> Result<Vec<SessionActivity>, ReadError> {
        Ok(self
            .context
            .writer
            .read(|reader| reader.activity_window(millis(since), millis(until), project))?)
    }

    pub fn project_activity(&self, starts: Vec<f64>, end: f64) -> Result<Vec<ProjectActivity>, ReadError> {
        let starts: Vec<_> = starts.into_iter().map(millis).collect();
        Ok(self.context.writer.read(|reader| reader.project_activity(&starts, millis(end)))?)
    }

    pub fn attention_list(
        &self,
        live: &[ChatSnapshot],
        seen: &[ChatRun],
    ) -> Result<Vec<AttentionItem>, ReadError> {
        Ok(self.context.writer.read(|reader| attention::attention(reader, live, seen))?)
    }

    pub fn my_prompts(&self) -> Result<MyPrompts, ReadError> {
        Ok(self.context.writer.read(crate::prompts::my_prompts)?)
    }

    /// A project as Markdown for another agent, secrets masked (FR-18). `agents` names them.
    pub fn project_context(
        &self,
        agents: &[AgentInfo],
        project: &str,
        language: Language,
    ) -> Result<ContextText, ReadError> {
        Ok(self.context.writer.read(|reader| {
            crate::context::project_context(
                reader,
                &self.context.host,
                agents,
                project,
                language,
                &self.context.instruction_files,
            )
        })?)
    }

    /// One conversation as Markdown for another agent, secrets masked (FR-18).
    pub fn session_context(
        &self,
        agents: &[AgentInfo],
        agent: &str,
        session: &str,
        language: Language,
    ) -> Result<ContextText, ReadError> {
        Ok(self
            .context
            .writer
            .read(|reader| crate::context::session_context(reader, agents, agent, session, language))?)
    }

    /// The conversations active since `since`, the start of the user's day, as Markdown with
    /// secrets masked (FR-30).
    pub fn today_conversations(
        &self,
        agents: &[AgentInfo],
        since: f64,
        language: Language,
    ) -> Result<ContextText, ReadError> {
        Ok(self
            .context
            .writer
            .read(|reader| crate::context::today(reader, agents, millis(since), language))?)
    }

    pub fn conversations_under(&self, dir: &Path) -> Result<u32, ReadError> {
        let count = self.context.writer.read(|reader| crate::conversations_under(reader, dir))?;
        Ok(u32::try_from(count).unwrap_or(u32::MAX))
    }
}

/// JavaScript numbers hold millisecond timestamps exactly.
#[expect(clippy::cast_possible_truncation, reason = "a timestamp in milliseconds is a whole number")]
fn millis(at: f64) -> Millis {
    at as Millis
}

#[cfg(test)]
mod tests;
