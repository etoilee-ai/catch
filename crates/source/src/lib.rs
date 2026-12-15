//! What every agent adapter implements, and the helpers they share.
//!
//! An adapter is a [`SourceReader`] (find the agent's files, read what was appended, reduce each
//! record to what the archive keeps) and a [`SourceParser`] (turn an archived record into events).
//! The two are separate because the archive outlives the agent's files: rebuilding the index runs
//! only the parser, over archived records.

pub mod files;

pub mod acp;
#[cfg(feature = "test-isolation")]
pub mod archive_contract;
pub mod chat_detail;
mod cli_host;
pub use catch_cli_maintenance::{cli, providers};
pub use cli_host::cli_host;
pub mod fingerprint;
pub mod history;
mod json;
mod jsonl;
pub mod patch;
pub mod raster;
mod records;
mod test_isolation;

use std::io;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use catch_domain::{AgentId, AgentInfo, Cursor, FileRole, HostEnv, ParsedRecord, SourceSessionTitle};

pub use json::{
    CUT, MAX_STRING, STRIPPED, canonical_json, cap_string, keep_string_list, marker_hash, marker_hash_of,
    strip_archived_strings, strip_strings, strip_strings_except, stripped, text_or_cut_head,
};
pub use jsonl::{
    JsonlBatch, JsonlIdentity, JsonlSnapshot, decode_jsonl_line, decode_jsonl_record, open_appended,
    open_jsonl_at, open_jsonl_snapshot, read_appended,
};
pub use records::{ReadBatch, RecordStream};
pub use test_isolation::{TEST_ISOLATION_ENABLED, assert_test_source_path, assert_test_source_watch};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscoveredFile {
    pub path: PathBuf,
    pub role: FileRole,
    /// When the file last changed, when the file system says; a sync reads newer files first.
    pub modified: Option<SystemTime>,
    /// Byte length of the actual source, observed with `modified` during discovery. Compressed
    /// sources use their on-disk size, not the stable archive path or decoded record length.
    pub size: Option<u64>,
    /// The user archived the conversation in the agent, which keeps the file apart from the
    /// others; lists leave archived conversations out unless asked to show them.
    pub archived: bool,
}

/// The files found, and the directories that could not be read. One unreadable directory never
/// hides the files of the others.
#[derive(Debug, Default)]
pub struct Discovery {
    pub files: Vec<DiscoveredFile>,
    pub failures: Vec<(PathBuf, io::Error)>,
}

/// Names from a separate source index, which can describe many conversations.
#[derive(Debug, Default)]
pub struct TitleDiscovery {
    pub titles: Vec<SourceSessionTitle>,
    pub failures: Vec<(PathBuf, io::Error)>,
}

pub trait SourceReader: Send + Sync {
    /// Opts this reader into descriptor-guarded scheduled reads. Unknown adapters fail closed.
    fn restrict_background(&mut self, _files: files::SourceFiles) -> bool {
        false
    }

    /// Readers with logical paths guard their resolved IO path before checking existence.
    fn source_exists(&self, path: &Path) -> io::Result<bool> {
        files::SourceFiles::default().exists(path)
    }

    /// Latest names in an external title index. Missing entries do not erase archived names.
    fn session_titles(&self) -> TitleDiscovery {
        TitleDiscovery::default()
    }

    /// An agent-owned, session-specific directory for referenced temporary raster images.
    /// The caller must open `relative` beneath `base` without following symlinks; this does not
    /// authorize text previews, directory discovery, or external-open actions.
    fn temporary_image_scope(&self, _cwd: &Path, _session: &str) -> Option<TemporaryImageScope> {
        None
    }

    /// The agent's session files that exist now.
    fn discover(&self) -> Discovery;

    /// What was appended since `cursor` (everything when `None`), one record at a time; `None`
    /// when the file is unchanged.
    fn open(
        &self,
        file: &DiscoveredFile,
        cursor: Option<&Cursor>,
    ) -> io::Result<Option<Box<dyn RecordStream + '_>>>;

    /// The records [`SourceReader::open`] gives, collected.
    fn read(&self, file: &DiscoveredFile, cursor: Option<&Cursor>) -> io::Result<Option<ReadBatch>> {
        self.open(file, cursor)?.map(|mut stream| ReadBatch::collect(stream.as_mut())).transpose()
    }

    /// Version of the rules that reduce records for the archive. Parsers read every version.
    fn strip_version(&self) -> u32;

    /// Whether the archive omitted data that now needs to be read from an available source again.
    fn needs_archive_refresh(&self, _version: u32, _role: FileRole) -> bool {
        false
    }

    /// Directories under which the agent creates or appends session files, watched recursively
    /// so a change starts a sync (FR-05). They need not exist yet: an agent creates them on first
    /// use. Source locations and directory validation also use these roots.
    fn watch_roots(&self) -> Vec<PathBuf>;

    /// Separate metadata files watched through their parents. These are optional source inputs,
    /// not session directories to display or require when validating a configuration directory.
    fn watch_files(&self) -> Vec<PathBuf> {
        Vec::new()
    }

    /// The current on-disk path for this file's stable archive path.
    fn source_path(&self, path: &Path) -> io::Result<PathBuf> {
        Ok(path.to_path_buf())
    }

    /// Where a file found at `path` was before, if the agent moves session files, as Codex does
    /// when the user archives a conversation. The archive then keeps the file's records and
    /// reading position under the new path instead of reading it again as another file.
    fn moved_from(&self, _path: &Path) -> Vec<PathBuf> {
        Vec::new()
    }
}

pub struct TemporaryImageScope {
    pub base: PathBuf,
    pub relative: PathBuf,
}

#[derive(Default)]
pub struct HistoryNeighbors<'a> {
    /// True only when the caller read reduced archive records instead of the source file.
    pub archived: bool,
    pub previous: Option<&'a str>,
    /// The next complete record, with its own logical entry ID prefix.
    pub next: Option<(&'a str, &'a str)>,
}

/// One ephemeral history projection, including the facts needed to scope and date its entries.
/// Lists retain detail presence as `()`; explicit detail reads retain the body as `String`.
#[derive(Default)]
pub struct HistoryRecord<D = ()> {
    pub session_id: Option<String>,
    pub at: Option<i64>,
    pub items: Vec<catch_domain::HistoryItem<D>>,
}

/// Identity and owner of a child session established by its own source record.
#[derive(Debug, PartialEq, Eq)]
pub struct HistoryBranchOrigin {
    pub id: String,
    pub session_id: String,
    pub label: Option<String>,
}

pub trait SourceParser: Send + Sync {
    fn parse(&self, record: &str) -> ParsedRecord;

    /// Removes bytes an earlier reducer accidentally retained. Called during indexing,
    /// including parser-version replay of source files that no longer exist. A replacement
    /// must preserve record identity and indexing facts; return `None` when already reduced.
    fn redact_archived(&self, _record: &str) -> Option<String> {
        None
    }

    /// Version of what [`SourceParser::parse`] makes of an archived record. When it changes, the
    /// engine parses the agent's archive again, including files the agent has deleted, so the
    /// index matches the new parser (ADR-0001 §3). `cargo xtask check` enforces raising it when a
    /// fixture snapshot's parsed record changes for an unchanged archived record.
    fn parse_version(&self) -> u32;

    /// A separate, ephemeral read model for original or stripped records. It never feeds import.
    fn history(&self, record: &str, id: &str) -> Vec<catch_domain::HistoryItem> {
        history::facts(self.parse(record), id)
    }

    /// Original files can describe the same input in more than one record. A parser can match
    /// those full source records before exposing rich details, without changing the index.
    /// Archive fallback must set `neighbors.archived` before interpreting encoded removal markers.
    fn history_with_neighbors(
        &self,
        record: &str,
        id: &str,
        _neighbors: HistoryNeighbors<'_>,
    ) -> Vec<catch_domain::HistoryItem> {
        self.history(record, id)
    }

    /// Project ordinary history metadata, bounded previews and detail presence without retaining bodies.
    /// Adapters can share one decoded record; rich bodies belong to explicit detail reads.
    /// This read model never feeds import; child history keeps its separate identity checks.
    /// A record naming a different session returns metadata without projecting its rich items.
    fn history_record(
        &self,
        record: &str,
        id: &str,
        session_id: &str,
        neighbors: HistoryNeighbors<'_>,
    ) -> HistoryRecord {
        let archived = neighbors.archived;
        let parsed = self.parse(record);
        let matches = parsed.session_id.as_deref().is_none_or(|id| id == session_id);
        HistoryRecord {
            session_id: parsed.session_id,
            at: parsed.at,
            items: if matches {
                history::list_items(self.history_with_neighbors(record, id, neighbors), archived)
            } else {
                vec![]
            },
        }
    }

    /// The changes the write tools in `record` recorded, each with the path its write reported
    /// (`Event::FileWritten`). An agent that keeps no changes in its records gives none.
    fn file_patches(&self, _record: &str) -> Vec<(String, Vec<catch_domain::PatchHunk>)> {
        Vec::new()
    }

    /// The marker an archived `record` keeps of each line of the changes its write tools recorded,
    /// each with the path its write reported, which serve as fingerprints of the exact text for
    /// writes that keep no fingerprint (ADR-0016 §5). An agent whose archive keeps no marker for
    /// each line gives none.
    fn archived_line_markers(&self, _record: &str) -> Vec<(String, Vec<catch_domain::MarkedHunk>)> {
        Vec::new()
    }

    fn history_branch_origin(&self, _record: &str) -> Option<HistoryBranchOrigin> {
        None
    }

    /// Called only after the engine verifies the selected child's source identity.
    fn history_branch_items(
        &self,
        record: &str,
        id: &str,
        neighbors: Option<HistoryNeighbors<'_>>,
    ) -> Vec<catch_domain::HistoryItem> {
        match neighbors {
            Some(neighbors) => self.history_with_neighbors(record, id, neighbors),
            None => self.history(record, id),
        }
    }
}

/// The command that continues a conversation, run in the conversation's working directory.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResumeCommand {
    pub program: String,
    pub args: Vec<String>,
}

pub struct SourceAdapter {
    pub id: AgentId,
    /// Shown to the user, e.g. "Claude Code".
    pub name: String,
    pub reader: Box<dyn SourceReader>,
    pub parser: Box<dyn SourceParser>,
    /// The command that continues the conversation with a given session id; `None` when the
    /// agent cannot reopen a conversation (FR-24).
    pub resume: Option<fn(&str) -> ResumeCommand>,
    pub setup: AgentSetup,
}

/// How the agent is installed and configured on the user's machine: what Catch needs to point the
/// user to it, find it and run it. These facts belong to the adapter so that nothing outside the
/// adapters and the registry names an agent (`cargo xtask check --only agent-ids`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AgentSetup {
    /// The variable the agent reads to move its configuration directory. A directory the user
    /// chooses for the agent reaches the adapter, resume and chat through it.
    pub config_variable: &'static str,
    /// The configuration directory in the user's home when that variable is not set.
    pub default_config_directory: &'static str,
    /// The folders in that directory that hold sessions, which the folder picker names.
    pub session_folders: &'static [&'static str],
    /// The folder in that directory where the agent reads the user's own skills, one folder per
    /// skill holding its `SKILL.md`. Catch puts its Skill there only when the user asks
    /// (ADR-0015 §6); the format drift review checks the folder against each reviewed CLI.
    pub skills_folder: &'static str,
    /// Files the agent reads as project instructions. They are configuration in artifact lists.
    pub instruction_files: &'static [&'static str],
    /// Configuration directories that can mark a session's working directory as a project.
    pub project_marker_dirs: &'static [&'static str],
    pub cli: cli::AgentCli,
    /// A Catch override accepted only when the maintenance override key is absent.
    pub legacy_cli_override: Option<&'static str>,
    /// The agent's official page on installing it.
    pub install_url: &'static str,
    /// The agent's official page on signing in.
    pub sign_in_url: &'static str,
    /// How native chat starts the agent; `None` when Catch offers no native chat with it.
    pub chat: Option<acp::AcpLaunch>,
}

impl AgentSetup {
    /// The agent's configuration directory on `host`: where the variable moves it, or else its
    /// default in the home.
    pub fn config_path(&self, host: &HostEnv) -> PathBuf {
        config_path(host, self.config_variable, self.default_config_directory)
    }

    /// Where the agent on `host` reads the user's own skills.
    pub fn skills_path(&self, host: &HostEnv) -> PathBuf {
        self.config_path(host).join(self.skills_folder)
    }
}

/// An agent's configuration directory on `host`: where `variable` moves it, or else `default` in
/// the home. Callers that know only these two facts of an agent, not its adapter, resolve it here.
pub use catch_cli_maintenance::config_path;

/// Instruction names for the agents included in this build.
pub fn instruction_files(adapters: &[SourceAdapter]) -> Vec<&'static str> {
    adapters.iter().flat_map(|adapter| adapter.setup.instruction_files.iter().copied()).collect()
}

/// Agent files and directories that only mark a project at the working directory itself.
pub fn project_markers(adapters: &[SourceAdapter]) -> Vec<&'static str> {
    adapters
        .iter()
        .flat_map(|adapter| adapter.setup.instruction_files.iter().chain(adapter.setup.project_marker_dirs))
        .copied()
        .collect()
}

impl SourceAdapter {
    /// What the rest of the app shows about the agent.
    pub fn info(&self) -> AgentInfo {
        AgentInfo {
            id: self.id.clone(),
            name: self.name.clone(),
            can_resume: self.resume.is_some(),
            session_folders: self.setup.session_folders.iter().map(|&folder| folder.to_owned()).collect(),
            install_url: self.setup.install_url.to_owned(),
            sign_in_url: self.setup.sign_in_url.to_owned(),
        }
    }

    /// The agent's configuration directory when `host` moves it, with the variable that does.
    pub fn config_directory<'a>(&self, host: &'a HostEnv) -> Option<(&'static str, &'a str)> {
        host.var(self.setup.config_variable).map(|path| (self.setup.config_variable, path))
    }
}

impl<'a> From<&'a SourceAdapter> for catch_cli_maintenance::Target<'a> {
    fn from(adapter: &'a SourceAdapter) -> Self {
        let chat = adapter.setup.chat;
        Self {
            name: &adapter.name,
            cli: adapter.setup.cli,
            config_variable: adapter.setup.config_variable,
            default_config_directory: adapter.setup.default_config_directory,
            recipe: chat.and_then(|launch| launch.cli_update),
        }
    }
}

impl std::fmt::Debug for SourceAdapter {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SourceAdapter").field("id", &self.id).finish_non_exhaustive()
    }
}

pub use catch_cli_maintenance::host_env_from_process;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skills_follow_the_configuration_directory_the_user_chose() {
        let setup = AgentSetup {
            config_variable: "AGENT_HOME",
            default_config_directory: ".agent",
            session_folders: &[],
            skills_folder: "skills",
            instruction_files: &[],
            project_marker_dirs: &[],
            cli: cli::AgentCli {
                program: "agent",
                override_variable: "AGENT_PATH",
                cmd_shim: false,
                native_npm_package: None,
            },
            legacy_cli_override: None,
            install_url: "",
            sign_in_url: "",
            chat: None,
        };
        let home = PathBuf::from("home");
        let mut host = HostEnv { home: home.clone(), vars: Default::default() };
        assert_eq!(setup.skills_path(&host), home.join(".agent").join("skills"));
        host.vars.insert("AGENT_HOME".into(), "chosen".into());
        assert_eq!(setup.skills_path(&host), Path::new("chosen").join("skills"));
    }
}

pub mod relay;
