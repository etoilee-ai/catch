//! Claude Code sessions: `<config>/projects/<encoded cwd>/<session id>.jsonl`, with sub-agent runs
//! in `<session id>/subagents/agent-<id>.jsonl` (older versions: `agent-<id>.jsonl` beside the
//! sessions). `<config>` is `$CLAUDE_CONFIG_DIR` or `~/.claude`.

mod archive;
mod background_tasks;
mod format;
mod history;
mod parse;
mod patches;
mod provenance;
mod temporary;
mod user_text;

use std::io;
use std::path::{Path, PathBuf};

use catch_domain::{AgentId, Cursor, FileRole, HostEnv, ParsedRecord};
use catch_source::acp::{AcpBundle, AcpLaunch};
use catch_source::{
    AgentSetup, DiscoveredFile, Discovery, RecordStream, ResumeCommand, SourceAdapter, SourceParser,
    SourceReader,
};

pub use archive::{STRIP_VERSION, archive_record};
pub use parse::parse_record;

pub const AGENT_ID: &str = "claude-code";

const SETUP: AgentSetup = AgentSetup {
    config_variable: catch_source::providers::CLAUDE_CODE.config_variable,
    default_config_directory: catch_source::providers::CLAUDE_CODE.default_config_directory,
    session_folders: &["projects"],
    skills_folder: "skills",
    instruction_files: &["CLAUDE.md"],
    project_marker_dirs: &[".claude"],
    cli: catch_source::providers::CLAUDE_CODE.cli,
    legacy_cli_override: Some("CATCH_CLAUDE_PATH"),
    install_url: "https://code.claude.com/docs/en/quickstart",
    sign_in_url: "https://code.claude.com/docs/en/iam",
    chat: Some(AcpLaunch {
        native_releases: catch_source::acp::NativeReleases::Channels {
            latest: "https://downloads.claude.ai/claude-code-releases/latest",
            stable: "https://downloads.claude.ai/claude-code-releases/stable",
            setting: "autoUpdatesChannel",
        },
        cli_update: catch_source::providers::CLAUDE_CODE.recipe,
        protocol: catch_source::acp::AcpProtocol::V2,
        adapter: "claude-agent-acp",
        bundle: AcpBundle::Executable,
        adapter_override: "CATCH_CLAUDE_AGENT_ACP_PATH",
        cli_variable: "CLAUDE_CODE_EXECUTABLE",
        env: &[("CLAUDE_CODE_ENTRYPOINT", "catch"), ("CLAUDE_AGENT_ACP_PROTOCOL", "auto")],
        override_env: &[("CLAUDE_AGENT_ACP_PROTOCOL", "v1")],
        bundled_runtime_options: &["NODE_OPTIONS", "NODE_PATH", "BUN_OPTIONS", "BUN_BE_BUN"],
        min_cli_version: None,
        occupied_reason: None,
    }),
};

pub fn adapter(host: &HostEnv) -> SourceAdapter {
    let config = SETUP.config_path(host);
    SourceAdapter {
        id: AgentId(AGENT_ID.to_owned()),
        name: "Claude Code".to_owned(),
        reader: Box::new(Reader {
            projects: config.join("projects"),
            host: host.clone(),
            files: Default::default(),
        }),
        parser: Box::new(Parser),
        resume: Some(resume),
        setup: SETUP,
    }
}

/// `claude --resume` reopens a conversation by its session id, in the directory it ran in.
fn resume(session_id: &str) -> ResumeCommand {
    ResumeCommand {
        program: SETUP.cli.program.to_owned(),
        args: vec!["--resume".to_owned(), session_id.to_owned()],
    }
}

struct Reader {
    projects: PathBuf,
    host: HostEnv,
    files: catch_source::files::SourceFiles,
}

impl SourceReader for Reader {
    fn restrict_background(&mut self, files: catch_source::files::SourceFiles) -> bool {
        self.files = files;
        true
    }
    fn source_exists(&self, path: &Path) -> io::Result<bool> {
        self.files.exists(path)
    }

    fn temporary_image_scope(&self, cwd: &Path, session: &str) -> Option<catch_source::TemporaryImageScope> {
        temporary::scope(&self.host, cwd, session)
    }

    fn discover(&self) -> Discovery {
        let mut found = Discovery::default();
        for project in self.files.entries(&self.projects, &mut found) {
            if !project.metadata.is_dir() {
                continue;
            }
            for path in self.files.entries(&project.path, &mut found) {
                if is_jsonl(&path) {
                    let sidechain = file_name(&path.path).starts_with("agent-");
                    found.files.push(file(path, sidechain));
                } else if path.metadata.is_dir() {
                    for sub in self.files.entries(&path.path.join("subagents"), &mut found) {
                        if is_jsonl(&sub) {
                            found.files.push(file(sub, true));
                        }
                    }
                }
            }
        }
        found.files.sort_by(|a, b| a.path.cmp(&b.path));
        found
    }

    fn open(
        &self,
        file: &DiscoveredFile,
        cursor: Option<&Cursor>,
    ) -> io::Result<Option<Box<dyn RecordStream + '_>>> {
        self.files.open_appended(&file.path, cursor, archive_record)
    }

    fn strip_version(&self) -> u32 {
        STRIP_VERSION
    }

    fn needs_archive_refresh(&self, version: u32, _role: FileRole) -> bool {
        // Each refresh is explicit. Main and sidechain sources still on disk are read again from the
        // start below this version, so that their records keep structure and their writes gain
        // fingerprints (ADR-0016 §4), which new records alone would not give them.
        const REFRESH_STRIP_VERSION: u32 = 11;
        version < REFRESH_STRIP_VERSION
    }

    fn watch_roots(&self) -> Vec<PathBuf> {
        vec![self.projects.clone()]
    }
}

/// Raise when what the parser makes of an already archived record changes, so archives are parsed
/// again (see [`SourceParser::parse_version`]).
pub const PARSE_VERSION: u32 = 16;

struct Parser;

impl SourceParser for Parser {
    fn redact_archived(&self, record: &str) -> Option<String> {
        archive::redact_archived(record)
    }
    fn parse_version(&self) -> u32 {
        PARSE_VERSION
    }

    fn parse(&self, record: &str) -> ParsedRecord {
        parse_record(record)
    }

    fn file_patches(&self, record: &str) -> Vec<(String, Vec<catch_domain::PatchHunk>)> {
        patches::file_patches(record)
    }

    fn archived_line_markers(&self, record: &str) -> Vec<(String, Vec<catch_domain::MarkedHunk>)> {
        patches::archived_markers(record)
    }

    fn history(&self, record: &str, id: &str) -> Vec<catch_domain::HistoryItem> {
        history::read(record, id)
    }

    fn history_with_neighbors(
        &self,
        record: &str,
        id: &str,
        neighbors: catch_source::HistoryNeighbors<'_>,
    ) -> Vec<catch_domain::HistoryItem> {
        if neighbors.archived { history::read_archived(record, id) } else { history::read(record, id) }
    }

    fn history_branch_origin(&self, record: &str) -> Option<catch_source::HistoryBranchOrigin> {
        history::branch_origin(record)
    }

    fn history_record(
        &self,
        record: &str,
        id: &str,
        session_id: &str,
        neighbors: catch_source::HistoryNeighbors<'_>,
    ) -> catch_source::HistoryRecord {
        let parsed = self.parse(record);
        let matches = parsed.session_id.as_deref().is_none_or(|id| id == session_id);
        catch_source::HistoryRecord {
            session_id: parsed.session_id,
            at: parsed.at,
            items: if matches { history::list(record, id, neighbors.archived) } else { vec![] },
        }
    }

    fn history_branch_items(
        &self,
        record: &str,
        id: &str,
        neighbors: Option<catch_source::HistoryNeighbors<'_>>,
    ) -> Vec<catch_domain::HistoryItem> {
        history::read_branch(record, id, neighbors.is_some_and(|neighbors| neighbors.archived))
    }
}

fn is_jsonl(entry: &catch_source::files::SourceEntry) -> bool {
    entry.path.extension().is_some_and(|ext| ext == "jsonl") && entry.metadata.is_file()
}

fn file_name(path: &Path) -> &str {
    path.file_name().and_then(|name| name.to_str()).unwrap_or_default()
}

fn file(entry: catch_source::files::SourceEntry, sidechain: bool) -> DiscoveredFile {
    let modified = entry.metadata.modified().ok();
    let size = Some(entry.metadata.len());
    DiscoveredFile {
        path: entry.path,
        role: if sidechain { FileRole::Sidechain } else { FileRole::Main },
        modified,
        size,
        archived: false,
    }
}
