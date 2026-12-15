//! Plain types shared by every layer. Nothing here does IO; `clock` only reads the system time.

mod agent_skill;
mod artifact_history;
mod attention;
mod channel;
mod chat;
mod chat_aliases;
mod chat_detail;
mod chat_issue;
mod chat_memory;
mod chat_setup;
mod cli_install;
mod cli_update;
pub mod clock;
mod engine_issue;
mod file_history;
mod file_reference;
mod fingerprint;
mod health;
mod history;
mod input;
mod input_receipt;
mod library_folders;
pub use library_folders::{LibraryFolder, LibraryFolders, LibraryProject, LibraryProjectState};
mod local_data;
mod markdown_generation;
pub use local_data::{DataFolder, DataPreview, LocalData};
pub use markdown_generation::MarkdownGeneration;
mod project;
mod prompts;
mod read_model;
mod resume;
pub use agent_cli_contract::shutdown;
mod source;
mod source_directory;
mod sync;
mod telemetry;
mod terminal_command;

pub use agent_cli_contract::{HostEnv, SystemText};
pub use agent_skill::{AgentSkill, AgentSkills, SkillState};
pub use artifact_history::{ArtifactChange, ArtifactHistory, ArtifactWrite, ArtifactWriteAction};
pub use attention::{AttentionItem, AttentionState, ChatRun, ChatRunEnd, ChatRunEvent};
pub use channel::BuildChannel;
pub use chat::{
    ChatCapability, ChatChoice, ChatDelta, ChatDetailFormat, ChatEntry, ChatEntryChange, ChatEntryNotice,
    ChatFailure, ChatHandoff, ChatHandoffText, ChatHistory, ChatHistoryBranch, ChatImage, ChatImageSender,
    ChatKind, ChatPhase, ChatRelay, ChatReplyStage, ChatRequest, ChatSetupIssue, ChatSnapshot,
    ChatSteerOutcome, ChatTerminal, ChatTool, ChatToolKind, HistoryItem,
};
pub use chat_aliases::ChatSourceAliases;
pub use chat_detail::{ChatDetail, ChatDetailBlock, ChatDetailText, ChatDetailView, ChatImageProblem};
pub use chat_issue::{ChatIssue, ChatStartupReason, ChatStartupStage};
pub use chat_setup::{ChatCliLaunchProblem, ChatSetupFailure, ChatSetupPath};
pub use cli_install::{
    CliAuthentication, CliInstallAction, CliInstallFailure, CliInstallPhase, CliInstallPlan,
    CliInstallProgress, CliInstallResult, CliInstallView, CliMaintenanceBlocked,
};
pub use cli_update::{
    CliUpdateCommand, CliUpdateFailure, CliUpdateMethod, CliUpdatePlan, CliUpdateReason, CliUpdateResult,
    CliUpdateView, CliVersionCheck,
};
pub use engine_issue::{EngineIssue, QuarantineReason};
pub use file_history::{
    FileChange, FileConversation, FileHistory, FileWrite, FileWrites, LineConversation, LineHistory,
    LineSelection, LineWrite, MatchedOn, MonthWrites, PatchHunk, RecordedChange, SourceWrites, WriteRecord,
    WriteSources,
};
pub use file_reference::{
    ChatFileIssue, ChatFileLocation, ChatFilePreview, ChatFileReference, ChatFileReferenceKind, ChatFileScope,
};
pub use fingerprint::{FingerprintHunk, FingerprintLine, HunkRange, MarkedHunk, holds_secrets};
pub use health::{
    Counted, LocationStatus, ReadProblem, SourceHealth, SourceLocation, UiHealth, UiPage, Unreadable,
};
pub use history::{ArchivedHistory, ChatHistoryResponse, HistoryIssue, HistoryNotice};
pub use input::{InputOrigin, InputProvenance, OriginEvidence};
pub use input_receipt::{InputDelivery, InputReceipt};
pub use project::{
    DirLevel, FolderAccess, FolderAccessState, GitEntry, GroupingIssue, GroupingReason, Observation,
    ObservationStatus, PENDING_PROJECT_ID, ProjectAssignment, ProjectChange, ProjectEdit, ProjectOverrides,
    ProtectedFolder, RemoteUnread, main_repository, without_credentials,
};
pub use prompts::{CommonPrompt, MyPrompts, Prompt};
pub use read_model::{
    ActiveSpan, AgentActivity, Artifact, ArtifactBody, ArtifactHit, ArtifactKind, ArtifactPreview,
    ArtifactSource, ContextText, ConversationMatches, DocumentPreviewFailure, Excluded, Language, LeftOut,
    MergedProject, Message, ProjectActivity, ProjectChanges, ProjectHit, ProjectOverview, ProjectPurpose,
    ProjectSummary, PromptPreview, PurposeSource, ReferencedFile, SearchHit, SearchPrompt, SearchResults,
    SearchTruncation, Sender, SessionActivity, SessionPage, SessionSummary, WrittenFile,
};
pub use resume::{ResumeFailure, Terminal};
pub use source::{
    AgentId, AgentInfo, ContextOrigin, Cursor, Event, FileRole, Fingerprint, ParsedRecord,
    SourceSessionTitle, WriteAction,
};
pub use source_directory::SourceDirectoryIssue;
pub use sync::{
    Changes, DataChanged, DroppedConversation, StoreFailure, StoreRecovery, SyncFailure, SyncStage,
    SyncStall, SyncState, Unread, WatchProblem, WriteRefusal,
};
pub use telemetry::{CopiedContext, TelemetrySettings, TelemetryStream, UiUsage};
pub use terminal_command::{TerminalCommand, TerminalCommandState};

/// Milliseconds since the Unix epoch, UTC.
pub type Millis = i64;
