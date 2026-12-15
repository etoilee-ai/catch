use serde::{Deserialize, Serialize};

use crate::{AgentId, Millis};

// Timestamps reach TypeScript as `number`: milliseconds since 1970 stay exact in a double until
// the year 287396, which is why the `specta(type = ..)` overrides below are safe.

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum Sender {
    User,
    Agent,
}

/// A project as lists show it. `id` is the project's root directory; unclassified sessions use
/// an empty id; pending project grouping uses [`crate::PENDING_PROJECT_ID`] and is not a project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ProjectSummary {
    pub id: String,
    /// The name the user gave it, or its directory's name.
    pub name: String,
    pub color: Option<String>,
    pub purpose: Option<String>,
    pub session_count: u32,
    pub agents: Vec<AgentId>,
    #[cfg_attr(feature = "specta", specta(type = Option<f64>))]
    pub last_activity: Option<Millis>,
}

/// A project the user merged into another, as the user knows it, so the merge can be undone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct MergedProject {
    pub id: String,
    /// The name the user gave it, or its directory's name.
    pub name: String,
}

/// How many conversations a project held with each agent, in all and in each span of time asked
/// for: the home page's activity chart and the first run's counts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ProjectActivity {
    /// As in [`ProjectSummary`]: empty for unclassified conversations.
    pub project_id: String,
    pub agents: Vec<AgentActivity>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct AgentActivity {
    pub agent: AgentId,
    /// The project's conversations in this agent; archived ones are left out, as the project list
    /// leaves them out.
    pub conversations: u32,
    /// For each span asked for, in order, how many of those conversations had a message in it.
    pub by_span: Vec<u32>,
    /// How many of those conversations had a message in any span asked for. One active in several
    /// spans counts in each of them but once here, so this is not the sum of `by_span`.
    pub in_spans: u32,
}

/// What a project's row in settings can undo: the projects merged into it and how many of its
/// conversations the user put there by hand.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ProjectChanges {
    pub project_id: String,
    pub merged: Vec<MergedProject>,
    pub placed_by_hand: u32,
}

/// What a project page says about a project beyond its list entry (PRD FR-14).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ProjectOverview {
    /// `None` when neither the user, the project's README nor its conversations say.
    pub purpose: Option<ProjectPurpose>,
    /// When the project's first conversation started.
    #[cfg_attr(feature = "specta", specta(type = Option<f64>))]
    pub started_at: Option<Millis>,
    /// Artifacts its conversations wrote (FR-28).
    pub artifact_count: u32,
}

/// What a project is for, and where those words come from: what the user wrote wins, then the
/// first paragraph of the project's README, then the first thing the user said in it (FR-14).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ProjectPurpose {
    pub text: String,
    pub source: PurposeSource,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum PurposeSource {
    Edited,
    Readme,
    FirstPrompt,
}

/// A conversation as lists show it, with its source title and verbatim messages.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct SessionSummary {
    pub agent: AgentId,
    pub session_id: String,
    pub project_id: String,
    pub cwd: Option<String>,
    /// Why this conversation's project is still pending; ordinary session payloads omit it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grouping_issue: Option<crate::GroupingIssue>,
    /// `None` when the session holds no words of the user (only system or tool content).
    pub first_prompt: Option<String>,
    /// The latest title recorded by the source, preferring a user-chosen name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_title: Option<String>,
    /// The record includes a user image message with no text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_user_image: Option<bool>,
    pub last_message: Option<String>,
    pub last_sender: Option<Sender>,
    pub turn_count: u32,
    /// Distinct files the conversation created or modified (FR-11, FR-28).
    pub files_changed: u32,
    #[cfg_attr(feature = "specta", specta(type = Option<f64>))]
    pub started_at: Option<Millis>,
    #[cfg_attr(feature = "specta", specta(type = Option<f64>))]
    pub updated_at: Option<Millis>,
    /// The user archived the conversation in its agent; lists show it only when asked to.
    pub archived: bool,
}

/// The newest sessions of a list and how many sessions the list has in all, read together so the
/// two always agree.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct SessionPage {
    pub sessions: Vec<SessionSummary>,
    pub total: u32,
}

/// The language of the text Catch writes for the user to read (PRD NFR-12).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum Language {
    Zh,
    En,
}

impl std::str::FromStr for Language {
    type Err = String;

    fn from_str(name: &str) -> Result<Self, String> {
        match name {
            "zh" => Ok(Self::Zh),
            "en" => Ok(Self::En),
            other => Err(format!("unknown language {other}; use zh or en")),
        }
    }
}

/// Markdown for the user to paste into an agent, with `masked` secrets replaced (FR-18, NFR-08).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ContextText {
    pub markdown: String,
    pub masked: u32,
}

/// A directory the user excluded (NFR-09), as stored: the excluded directories list it so, which
/// may differ from how the user gave it. `deleted` is how many conversations excluding it deleted.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Excluded {
    pub dir: String,
    pub deleted: u32,
}

/// One message of a conversation's main thread, verbatim.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Message {
    pub sender: Sender,
    pub text: String,
    pub at: Option<Millis>,
}

/// The last write to one file, from any conversation, and whether an agent created the file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WrittenFile {
    pub source: ArtifactSource,
    pub path: String,
    pub agent: AgentId,
    pub session_id: String,
    /// `""` for an unclassified conversation.
    pub project_id: String,
    /// Where that conversation ran, when its records said.
    pub cwd: Option<String>,
    pub at: Option<Millis>,
    pub created: bool,
    /// What the user last said in the conversation's main thread before this write, verbatim.
    pub prompt: Option<String>,
}

/// The kinds of written files listed as artifacts (FR-28); code, configuration and test samples
/// are not artifacts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum ArtifactKind {
    Document,
    WebPage,
    Spreadsheet,
    Image,
}

/// How a file was associated with a conversation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum ArtifactSource {
    AgentWrite,
    SessionWindow,
}

/// A file an agent wrote that the user may look for again, at its last version (FR-28).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Artifact {
    pub source: ArtifactSource,
    pub path: String,
    pub kind: ArtifactKind,
    /// The title the document gives itself (a Markdown heading, an HTML title); `None` when it
    /// gives none or cannot be read, and the file's name stands for it.
    pub title: Option<String>,
    /// The conversation that wrote the last version.
    pub agent: AgentId,
    pub session_id: String,
    pub project_id: String,
    #[cfg_attr(feature = "specta", specta(type = Option<f64>))]
    pub written_at: Option<Millis>,
    pub created: bool,
    /// What the user last said before that version was written, verbatim (FR-29).
    pub prompt: Option<String>,
    /// The file was moved or deleted after the agent wrote it; the record stays.
    pub missing: bool,
    /// Local files a web page uses (images, styles, sub-pages), and the ones they use in turn.
    /// They are listed here rather than as artifacts of their own.
    pub references: Vec<ReferencedFile>,
    /// Catch stopped following links before reading every page this one leads to, so
    /// `references` may be incomplete.
    pub references_cut: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ReferencedFile {
    pub path: String,
    pub missing: bool,
}

/// A conversation a search found, counting recorded inputs separately from its source title.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ConversationMatches {
    pub session: SessionSummary,
    pub matches: u32,
    /// Matching source-title ranges, in Unicode code points; never included in `matches`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub title_highlights: Vec<(u32, u32)>,
    /// The excerpt and timestamp of the same input as source.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<PromptPreview>,
    /// The newest matching input, absent when only the source title matched.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<SearchPrompt>,
}

/// Context around the first FTS match in the selected input.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct PromptPreview {
    pub snippet: String,
    pub highlights: Vec<(u32, u32)>,
    #[cfg_attr(feature = "specta", specta(type = Option<f64>))]
    pub at: Option<Millis>,
}

/// An exact recorded input, shared with the conversation history's file/record identity.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct SearchPrompt {
    pub record_id: String,
    pub text: String,
    /// Verified independently of reading the main transcript; absent for a main-thread input.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<crate::ChatHistoryBranch>,
}

/// A matching prompt or conversation title, with ranges in characters of `snippet`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct SearchHit {
    pub session: SessionSummary,
    pub snippet: String,
    pub highlights: Vec<(u32, u32)>,
    #[cfg_attr(feature = "specta", specta(type = Option<f64>))]
    pub at: Option<Millis>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<SearchPrompt>,
}

/// Original document context and matched character ranges.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ArtifactBody {
    pub snippet: String,
    pub highlights: Vec<(u32, u32)>,
}

/// An artifact whose file name or title matches, with the matched ranges in characters of `name`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ArtifactHit {
    pub source: ArtifactSource,
    pub path: String,
    /// The file name or title that matched.
    pub name: String,
    pub highlights: Vec<(u32, u32)>,
    #[serde(default)]
    pub body: Option<ArtifactBody>,
    pub kind: ArtifactKind,
    /// The conversation that wrote the last version.
    pub agent: AgentId,
    pub session_id: String,
    pub project_id: String,
    #[cfg_attr(feature = "specta", specta(type = Option<f64>))]
    pub written_at: Option<Millis>,
    /// The file was moved or deleted after the agent wrote it.
    pub missing: bool,
}

/// A project whose name matches a search, with the matched ranges in characters of its name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ProjectHit {
    pub project: ProjectSummary,
    pub highlights: Vec<(u32, u32)>,
}

/// What a search found (FR-12): conversation titles, the user's words, artifact names and
/// project names.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct SearchResults {
    pub conversations: Vec<SearchHit>,
    pub prompts: Vec<SearchHit>,
    pub artifacts: Vec<ArtifactHit>,
    pub projects: Vec<ProjectHit>,
    /// What matched but is left out on purpose, so finding nothing can say it was not all.
    pub left_out: LeftOut,
    /// Which categories have visible matches beyond the result limit.
    pub truncated: SearchTruncation,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct SearchTruncation {
    pub conversations: bool,
    pub prompts: bool,
    pub artifacts: bool,
}

/// Matches a search left out because a conversation was archived or its project was hidden.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct LeftOut {
    pub conversations: u32,
    pub prompts: u32,
    pub artifacts: u32,
    pub projects: u32,
}

impl SearchResults {
    /// Whether the search found nothing in any of its scopes.
    pub fn is_empty(&self) -> bool {
        self.conversations.is_empty()
            && self.prompts.is_empty()
            && self.artifacts.is_empty()
            && self.projects.is_empty()
    }
}

/// A stretch of a conversation with messages going back and forth, from its first to its last
/// message or tool call; the projects page draws one capsule for each on its timeline.
/// A windowed read may return only edge context from a longer stretch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ActiveSpan {
    #[cfg_attr(feature = "specta", specta(type = f64))]
    pub start: Millis,
    #[cfg_attr(feature = "specta", specta(type = f64))]
    pub end: Millis,
}

/// When one conversation was active, oldest stretch first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct SessionActivity {
    pub agent: AgentId,
    pub session_id: String,
    pub spans: Vec<ActiveSpan>,
}

/// What the projects page shows of an artifact in place, without opening it in another app.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ArtifactPreview {
    /// A document, a table or a page as text. `truncated` when the file holds more than was read.
    Text { text: String, truncated: bool },
    /// Offline document text converted to Markdown; layout and embedded images are not preserved.
    Document { text: String, truncated: bool },
    /// A document that could not be converted, with facts read from the opened file.
    DocumentUnavailable {
        reason: DocumentPreviewFailure,
        #[cfg_attr(feature = "specta", specta(type = f64))]
        size_bytes: u64,
        #[cfg_attr(feature = "specta", specta(type = Option<f64>))]
        modified_at: Option<Millis>,
    },
    /// A picture as a `data:` URL, so the page shows it without reaching the file system.
    Image { data_url: String },
    /// A kind Catch does not show in place or a picture too large to
    /// read whole; opening it in its default app still works.
    Unavailable,
}

/// Why a local document could not be shown; wording belongs to the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum DocumentPreviewFailure {
    Encrypted,
    NeedsOcr,
    NoText,
    TooLarge,
    TimedOut,
    Busy,
    ConversionFailed,
}
