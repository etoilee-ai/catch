//! Decode HTTP arguments for the supported UI reads. The desktop and this transport share
//! typed read use cases and failure classification in `catch_engine::reads`.

use std::path::Path;
use std::sync::Arc;

use catch_domain::{HostEnv, SyncState};
use catch_engine::EngineError;
use catch_engine::history::HistoryError;
use catch_engine::reads::{ReadContext, ReadError as UseCaseError};
use catch_engine::writer::{BackgroundWriter, WriteError};
use catch_store::StoreError;
use serde::Serialize;
use serde_json::{Value, json};

/// The engine the server reads, as the desktop's shared state holds it.
pub struct Engine {
    pub writer: Arc<BackgroundWriter>,
    pub data_dir: std::path::PathBuf,
    pub shown: catch_engine::open::Shown,
    pub host: HostEnv,
    /// Whether the home is the server's own copy, which it may write in, rather than a path that
    /// parsed conversations only name.
    pub own_home: bool,
    pub reads: Arc<ReadContext>,
    pub events: Arc<crate::events::Events>,
    /// The agents Catch reads, which the copied context names.
    pub agents: Vec<catch_domain::AgentInfo>,
    /// The live chats, when the server reads an agent home whose conversations can be reopened.
    pub chats: Option<Arc<catch_chat::Chats>>,
}

/// The same owner-classified failures as the desktop, plus malformed HTTP arguments.
#[derive(Debug, Serialize, thiserror::Error)]
#[serde(untagged)]
pub enum ReadError {
    #[error(transparent)]
    Read(#[from] UseCaseError),
    #[error(transparent)]
    Chat(#[from] catch_chat::ChatCallError),
    #[error(transparent)]
    Request(#[from] RequestError),
    #[error(transparent)]
    Skill(#[from] catch_engine::agent_skill::SkillError),
    #[error(transparent)]
    TerminalCommand(#[from] catch_engine::terminal_command::TerminalCommandError),
}

#[derive(Debug, Serialize, thiserror::Error)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RequestError {
    #[error("no recovery is offered")]
    NoRecovery,
    #[error("{message}")]
    Failed { message: catch_domain::SystemText, retryable: bool },
}

impl From<StoreError> for ReadError {
    fn from(err: StoreError) -> Self {
        UseCaseError::from(err).into()
    }
}
impl From<EngineError> for ReadError {
    fn from(err: EngineError) -> Self {
        UseCaseError::from(err).into()
    }
}
impl From<WriteError> for ReadError {
    fn from(err: WriteError) -> Self {
        UseCaseError::from(err).into()
    }
}
impl From<HistoryError> for ReadError {
    fn from(err: HistoryError) -> Self {
        UseCaseError::from(err).into()
    }
}
impl From<catch_chat::ChatError> for ReadError {
    fn from(err: catch_chat::ChatError) -> Self {
        match err.classify() {
            Ok(err) => err.into(),
            Err(err) => UseCaseError::from(err).into(),
        }
    }
}

pub fn bad_request(message: impl Into<String>) -> ReadError {
    RequestError::Failed { message: catch_domain::SystemText::verbatim(message), retryable: false }.into()
}

pub fn answer(engine: &Engine, method: &str, args: &Value) -> Result<Value, ReadError> {
    crate::methods::dispatch(METHODS, engine, method, args)
        .unwrap_or_else(|| Err(bad_request(format!("the development server does not answer {method}"))))
}

crate::methods::methods! { engine;
    "damagedCopiesKept" => DamagedCopiesKept {} {
        Ok(json!(catch_store::damaged_copies_kept(&engine.data_dir)?))
    },
    "libraryFolders" => LibraryFolders { project: Option<String> } { Ok(json!(engine.reads.request().library_folders(project.as_deref())?)) },
    "libraryConversation" => LibraryConversation { agent: String, session_id: String } { Ok(json!(engine.reads.request().library_conversation(&agent, &session_id)?)) },
    "libraryDocuments" => LibraryDocuments { folder: String } { Ok(json!(engine.reads.request().library_documents(&folder)?)) },
    "libraryToday" => LibraryToday { since: f64 } { Ok(json!(engine.reads.request().library_today(since)?)) },
    "libraryBody" => LibraryBody { relative: String } { Ok(json!(engine.reads.request().library_body(&relative)?)) },
    "localData" => LocalData { preview: catch_domain::DataPreview, dir: Option<String> } { Ok(json!(engine.reads.request().local_data(preview,dir.as_deref())?)) },
    "markdownGeneration" => MarkdownGeneration {} { Ok(json!(engine.reads.request().markdown_generation()?)) },
    "markdownLibrary" => MarkdownLibrary {} { Ok(json!(engine.reads.request().markdown_library()?)) },
    "homeDir" => HomeDir {  } { Ok(json!(engine.host.home.to_string_lossy())) },
    "listAgents" => ListAgents {  } { Ok(json!(engine.agents)) },
    "syncState" => SyncState {  } { Ok(json!(engine.writer.state())) },
    "syncStall" => SyncStall {  } { Ok(json!(engine.writer.stall())) },
    "watchProblem" => WatchProblem {  } { Ok(json!(engine.writer.watch_problem())) },
    "firstRunDone" => FirstRunDone {  } {
        Ok(json!(engine.reads.request().first_run_done()?))
    },
    "listProjects" => ListProjects {  } {
        Ok(json!(engine.reads.request().list_projects()?))
    },
    "hiddenProjects" => HiddenProjects {  } {
        Ok(json!(engine.reads.request().hidden_projects()?))
    },
    "projectChanges" => ProjectChanges {  } {
        Ok(json!(engine.reads.request().project_changes()?))
    },
    "excludedDirs" => ExcludedDirs {  } {
        Ok(json!(engine.reads.request().excluded_dirs()?))
    },
    "listSessions" => ListSessions { project_id: Option<String>, agent: Option<String>, archived: bool, limit: u32 } {
        Ok(json!(engine.reads.request().list_sessions(project_id.as_deref(), agent.as_deref(), archived, limit)?))
    },
    "placedSessions" => PlacedSessions { project_id: String } {
        Ok(json!(engine.reads.request().placed_sessions(&project_id)?))
    },
    "folderAccess" => FolderAccess {  } {
        Ok(json!(engine.reads.request().folder_access()?))
    },
    "projectOverview" => ProjectOverview { project_id: String } {
        Ok(json!(engine.reads.request().project_overview(&project_id)?))
    },
    "projectPurposes" => ProjectPurposes { project_ids: Vec<String> } {
        Ok(json!(engine.reads.request().project_purposes(&project_ids)?))
    },
    "listArtifacts" => ListArtifacts { project_id: Option<String> } {
        Ok(json!(engine.reads.request().list_artifacts(project_id.as_deref(), |files| engine.shown.record(project_id.as_deref(), files))?))
    },
    "artifactHistory" => ArtifactHistory { path: String } {
        Ok(json!(engine.reads.request().artifact_history(&path)?))
    },
    "artifactChanges" => ArtifactChanges { path: String } {
        Ok(json!(engine.reads.request().artifact_changes(&path)?))
    },
    "search" => Search { query: String, bodies: Option<bool> } {
        Ok(json!(engine.reads.request().search_with_bodies(&query, bodies.unwrap_or(false))?))
    },
    "searchArtifacts" => SearchArtifacts { query: String } {
        Ok(json!(engine.reads.request().search_artifacts(&query)?))
    },
    "searchConversations" => SearchConversations { query: String } {
        Ok(json!(engine.reads.request().search_conversations(&query)?))
    },
    "sessionActivity" => SessionActivity { since: f64, until: f64, project_id: Option<String> } {
        Ok(json!(engine.reads.request().session_activity(since, until, project_id.as_deref())?))
    },
    "projectActivity" => ProjectActivity { starts: Vec<f64>, end: f64 } {
        Ok(json!(engine.reads.request().project_activity(starts, end)?))
    },
    "myPrompts" => MyPrompts {  } {
        Ok(json!(engine.reads.request().my_prompts()?))
    },
    "projectContext" => ProjectContext { project_id: String, language: catch_domain::Language } {
        Ok(json!(engine.reads.request().project_context(&engine.agents, &project_id, language)?))
    },
    "sessionContext" => SessionContext { agent: String, session_id: String, language: catch_domain::Language } {
        Ok(json!(engine.reads.request().session_context(&engine.agents, &agent, &session_id, language)?))
    },
    "todayConversations" => TodayConversations { since: f64, language: catch_domain::Language } {
        Ok(json!(engine.reads.request().today_conversations(&engine.agents, since, language)?))
    },
    "conversationsUnder" => ConversationsUnder { dir: String } {
        Ok(json!(engine.reads.request().conversations_under(Path::new(&dir))?))
    },
    "chatHistory" => ChatHistory { agent: String, session_id: String, branch_id: Option<String>, known_revision: Option<String> } {
        Ok(json!(engine.reads.request().chat_history(&agent, &session_id, branch_id.as_deref(), known_revision.as_deref())?))
    },
    "chatHistoryDetail" => ChatHistoryDetail { agent: String, session_id: String, entry_id: String, branch_id: Option<String> } {
        Ok(json!(engine.reads.request().chat_history_detail(&agent, &session_id, &entry_id, branch_id.as_deref())?))
    },
    "chatHistoryImage" => ChatHistoryImage { agent: String, session_id: String, entry_id: String, branch_id: Option<String> } {
        Ok(json!(engine.reads.request().chat_history_image(&agent, &session_id, &entry_id, branch_id.as_deref())?))
    },
    "sourceHealth" => SourceHealth {  } {
        Ok(json!(engine.reads.request().source_health(&engine.agents)?))
    },
    "sourceLocations" => SourceLocations {  } {
        Ok(json!(engine.reads.request().source_locations()))
    },
    "sourceDirectories" => SourceDirectories {  } {
        Ok(json!(engine.reads.request().source_directories()?))
    },
    "attentionList" => AttentionList {} {
        let live = engine.chats.as_ref().map(|chats| chats.list()).unwrap_or_default();
        let seen = engine.chats.as_ref().map(|chats| chats.seen_runs()).unwrap_or_default();
        Ok(json!(engine.reads.request().attention_list(&live, &seen)?))
    },
    "previewArtifact" => PreviewArtifact { path: String } {
        catch_engine::preview::preview_artifact(&engine.shown, &engine.host, &path)
            .map(|preview| json!(preview)).map_err(|error| bad_request(error.to_string()))
    },
}

pub fn synced(engine: &Engine) -> bool {
    matches!(engine.writer.state(), SyncState::Synced { .. } | SyncState::SyncedWithErrors { .. })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn engine_errors_preserve_desktop_read_classification() {
        assert!(matches!(
            ReadError::from(EngineError::Store(StoreError::Missing("data".into()))),
            ReadError::Read(UseCaseError::NoDataYet)
        ));
        let source = EngineError::SourceDirectory(catch_domain::SourceDirectoryIssue::UnsupportedAgent);
        assert_eq!(serde_json::to_value(ReadError::from(source)).unwrap()["kind"], "source_directory");
        let store = EngineError::Store(StoreError::Damaged { path: "data".into() });
        let error = serde_json::to_value(ReadError::from(store)).unwrap();
        assert_eq!(error["kind"], "store");
        assert_eq!(error["retryable"], false);
    }
}
