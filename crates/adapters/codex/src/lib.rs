//! Codex sessions: one rollout file per thread at
//! `<home>/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl`, where `<home>` is `$CODEX_HOME`
//! or `~/.codex`. The first record, `session_meta`, says which thread the file holds and who
//! started it; threads Codex starts itself, such as the sub-agents it spawns, are side branches of
//! the conversation that started them. Archiving a conversation moves its rollout, under the same
//! name, to `<home>/archived_sessions/`; unarchiving moves it back to the day it was started.
//! A rollout's archive path always ends in `.jsonl`, even when Codex stores a `.jsonl.zst` file.

mod archive;
mod format;
mod history;
mod input;
mod parse;
mod patch;
mod patches;
mod thread;
mod titles;

use std::collections::{BTreeMap, HashMap};
use std::io::{self, BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use catch_domain::{AgentId, Cursor, FileRole, HostEnv, ParsedRecord};
use catch_source::acp::{AcpBundle, AcpLaunch, CliVersion};
use catch_source::{
    AgentSetup, DiscoveredFile, Discovery, RecordStream, SourceAdapter, SourceParser, SourceReader,
};
use serde_json::Value;

pub use archive::{STRIP_VERSION, archive_record};
pub use parse::parse_record;

pub const AGENT_ID: &str = "codex";

/// How deep under `sessions/` rollouts sit (`YYYY/MM/DD/<file>`).
const LAYOUT_DEPTH: usize = 4;
/// A `session_meta` record holds Codex's instructions and can run to tens of kilobytes; a first
/// line longer than this is not one Catch can classify.
const MAX_FIRST_LINE: u64 = 1 << 20;

const SETUP: AgentSetup = AgentSetup {
    config_variable: catch_source::providers::CODEX.config_variable,
    default_config_directory: catch_source::providers::CODEX.default_config_directory,
    session_folders: &["sessions", "archived_sessions"],
    skills_folder: "skills",
    instruction_files: &["AGENTS.md"],
    project_marker_dirs: &[],
    // The npm CLI can be installed as a .cmd shim, which the Codex ACP adapter starts with
    // cross-spawn.
    cli: catch_source::providers::CODEX.cli,
    legacy_cli_override: Some("CATCH_CODEX_PATH"),
    install_url: "https://developers.openai.com/codex/cli",
    sign_in_url: "https://developers.openai.com/codex/auth",
    chat: Some(AcpLaunch {
        protocol: catch_source::acp::AcpProtocol::V2,
        adapter: "codex-acp",
        bundle: AcpBundle::NodeScript { runtime: "codex-node" },
        adapter_override: "CATCH_CODEX_ACP_PATH",
        cli_variable: "CODEX_PATH",
        env: &[],
        override_env: &[],
        bundled_runtime_options: &["NODE_OPTIONS", "NODE_PATH"],
        // Catch owns this ACP compatibility floor. The pinned adapter needs this app-server schema
        // for v2 insertion and foreground work, even if a standalone maintenance host needs less.
        min_cli_version: Some(CliVersion { prefix: "codex-cli ", minimum: [0, 173, 0] }),
        native_releases: catch_source::acp::NativeReleases::Tag {
            url: "https://releases.openai.com/codex/channels/latest",
            prefix: "rust-v",
        },
        cli_update: catch_source::providers::CODEX.recipe,
        occupied_reason: Some("thread_active_writer"),
    }),
};

pub fn adapter(host: &HostEnv) -> SourceAdapter {
    let home = SETUP.config_path(host);
    SourceAdapter {
        id: AgentId(AGENT_ID.to_owned()),
        name: "Codex".to_owned(),
        reader: Box::new(Reader {
            files: Default::default(),
            sessions: home.join("sessions"),
            archived: home.join("archived_sessions"),
            roles: Mutex::default(),
            titles: titles::Index::new(home.join("session_index.jsonl")),
        }),
        parser: Box::new(Parser),
        resume: Some(|id| catch_source::ResumeCommand {
            program: SETUP.cli.program.into(),
            args: vec!["resume".into(), id.into()],
        }),
        setup: SETUP,
    }
}

struct Reader {
    files: catch_source::files::SourceFiles,
    titles: titles::Index,
    sessions: PathBuf,
    /// Where Codex moves the rollouts of conversations the user archives, and back on unarchive.
    archived: PathBuf,
    /// What a file's first record says, read once: Codex never rewrites it.
    roles: Mutex<HashMap<PathBuf, FirstRecord>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum FirstRecord {
    Role(FileRole),
    /// A file Catch cannot read, and why.
    Unreadable(&'static str),
}

impl SourceReader for Reader {
    fn restrict_background(&mut self, files: catch_source::files::SourceFiles) -> bool {
        self.files = files;
        self.titles.files = self.files.clone();
        true
    }
    fn source_exists(&self, path: &Path) -> io::Result<bool> {
        self.files.exists(path)
    }

    fn session_titles(&self) -> catch_source::TitleDiscovery {
        self.titles.read()
    }

    fn discover(&self) -> Discovery {
        let mut found = Discovery::default();
        let mut rollouts = BTreeMap::new();
        collect(&self.files, &self.sessions, LAYOUT_DEPTH, &mut rollouts, &mut found);
        collect(&self.files, &self.archived, LAYOUT_DEPTH, &mut rollouts, &mut found);
        let mut roles = self.roles.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        for (path, entry) in rollouts {
            let source = entry.path;
            let first = match roles.get(&source) {
                Some(first) => first.clone(),
                None => match first_record(&self.files, &source) {
                    Ok(Some(first)) => roles.entry(source.clone()).or_insert(first).clone(),
                    // Codex is still writing the first record; the next sync finds it complete.
                    Ok(None) => continue,
                    Err(err) if err.kind() == io::ErrorKind::NotFound => continue,
                    Err(err) => {
                        found.failures.push((source, err));
                        continue;
                    }
                },
            };
            match first {
                FirstRecord::Role(role) => {
                    let modified = entry.metadata.modified().ok();
                    let size = Some(entry.metadata.len());
                    let archived = path.starts_with(&self.archived);
                    found.files.push(DiscoveredFile { path, role, modified, size, archived });
                }
                FirstRecord::Unreadable(reason) => {
                    found.failures.push((source, io::Error::new(io::ErrorKind::InvalidData, reason)));
                }
            }
        }
        found
    }

    fn open(
        &self,
        file: &DiscoveredFile,
        cursor: Option<&Cursor>,
    ) -> io::Result<Option<Box<dyn RecordStream + '_>>> {
        self.files.open_appended(&self.source_path(&file.path)?, cursor, archive_record)
    }

    fn strip_version(&self) -> u32 {
        STRIP_VERSION
    }

    fn needs_archive_refresh(&self, version: u32, _role: FileRole) -> bool {
        // Sources still on disk are read again from the start below this version, so that their
        // records keep structure and their writes gain fingerprints (ADR-0016 §4), which new
        // records alone would not give them.
        const REFRESH_STRIP_VERSION: u32 = 5;
        version < REFRESH_STRIP_VERSION
    }

    fn watch_roots(&self) -> Vec<PathBuf> {
        vec![self.sessions.clone(), self.archived.clone()]
    }

    fn watch_files(&self) -> Vec<PathBuf> {
        vec![self.titles.path.clone()]
    }

    fn source_path(&self, path: &Path) -> io::Result<PathBuf> {
        if self.files.exists(path)? {
            return Ok(path.to_path_buf());
        }
        Ok(path.with_extension("jsonl.zst"))
    }

    fn moved_from(&self, path: &Path) -> Vec<PathBuf> {
        let Some(name) = path.file_name() else { return Vec::new() };
        if path.starts_with(&self.archived) {
            day_of(name).map(|day| self.sessions.join(day).join(name)).into_iter().collect()
        } else {
            vec![self.archived.join(name)]
        }
    }
}

/// The `YYYY/MM/DD` directory a rollout named `rollout-YYYY-MM-DDThh-mm-ss-<thread id>.jsonl` sits
/// in under `sessions/`: Codex names the file and its directory from the same local start time.
fn day_of(name: &std::ffi::OsStr) -> Option<PathBuf> {
    let date = name.to_str()?.strip_prefix("rollout-")?.get(..10)?;
    let mut parts = date.split('-');
    let (year, month, day) = (parts.next()?, parts.next()?, parts.next()?);
    let digits = |part: &str, len: usize| part.len() == len && part.bytes().all(|b| b.is_ascii_digit());
    (digits(year, 4) && digits(month, 2) && digits(day, 2)).then(|| [year, month, day].iter().collect())
}

/// Raise when what the parser makes of an already archived record changes, so archives are parsed
/// again (see [`SourceParser::parse_version`]).
pub const PARSE_VERSION: u32 = 10;

struct Parser;

impl SourceParser for Parser {
    fn parse_version(&self) -> u32 {
        PARSE_VERSION
    }

    fn history(&self, record: &str, id: &str) -> Vec<catch_domain::HistoryItem> {
        history::read(record, id)
    }

    fn history_branch_origin(&self, record: &str) -> Option<catch_source::HistoryBranchOrigin> {
        thread::history_branch_origin(record)
    }
    fn history_with_neighbors(
        &self,
        record: &str,
        id: &str,
        neighbors: catch_source::HistoryNeighbors<'_>,
    ) -> Vec<catch_domain::HistoryItem> {
        history::read_with_neighbors(record, id, Some(neighbors))
    }
    fn parse(&self, record: &str) -> ParsedRecord {
        parse_record(record)
    }

    fn file_patches(&self, record: &str) -> Vec<(String, Vec<catch_domain::PatchHunk>)> {
        patches::file_patches(record)
    }

    fn history_record(
        &self,
        record: &str,
        id: &str,
        session_id: &str,
        neighbors: catch_source::HistoryNeighbors<'_>,
    ) -> catch_source::HistoryRecord {
        history::read_record(record, id, Some(session_id), Some(neighbors))
    }
}

/// The plain rollout wins if both representations are present, as it does in Codex.
fn collect(
    files: &catch_source::files::SourceFiles,
    dir: &Path,
    depth: usize,
    rollouts: &mut BTreeMap<PathBuf, catch_source::files::SourceEntry>,
    found: &mut Discovery,
) {
    for entry in files.entries(dir, found) {
        let path = &entry.path;
        let name = path.file_name().and_then(|name| name.to_str()).unwrap_or_default();
        if entry.metadata.is_dir() {
            if depth > 1 {
                collect(files, path, depth - 1, rollouts, found);
            }
        } else if name.starts_with("rollout-") && name.ends_with(".jsonl") {
            rollouts.insert(path.clone(), entry);
        } else if name.starts_with("rollout-") && name.ends_with(".jsonl.zst") {
            rollouts.entry(path.with_extension("")).or_insert(entry);
        }
    }
}

/// What a rollout's first record says; `None` while that record is still being written. Without a
/// `session_meta` record no record of the file names its thread, so nothing in it could be shown:
/// such a file, which Codex wrote before it recorded `session_meta` (mid-2025), is reported in the
/// source's health instead of being read.
fn first_record(files: &catch_source::files::SourceFiles, path: &Path) -> io::Result<Option<FirstRecord>> {
    let mut line = Vec::new();
    BufReader::new(files.open_jsonl_at(path, 0)?).take(MAX_FIRST_LINE).read_until(b'\n', &mut line)?;
    if line.last() != Some(&b'\n') {
        return Ok(u64::try_from(line.len()).is_ok_and(|len| len >= MAX_FIRST_LINE).then_some(
            FirstRecord::Unreadable("the first record of this Codex session is too long to read"),
        ));
    }
    let Ok(record) = serde_json::from_slice::<Value>(&line) else {
        return Ok(Some(FirstRecord::Unreadable("the first record of this Codex session is not JSON")));
    };
    let meta =
        record.get("payload").filter(|_| record.get("type").and_then(Value::as_str) == Some("session_meta"));
    Ok(Some(match meta {
        Some(meta) if thread::started_by_user(meta) => FirstRecord::Role(FileRole::Main),
        Some(_) => FirstRecord::Role(FileRole::Sidechain),
        None => FirstRecord::Unreadable(
            "Codex wrote this session in a format older than Catch reads (before session_meta records)",
        ),
    }))
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;

    fn host(home: &Path) -> HostEnv {
        HostEnv { home: home.to_path_buf(), vars: Default::default() }
    }

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::File::create(path).unwrap().write_all(text.as_bytes()).unwrap();
    }

    #[test]
    fn rollouts_are_found_by_date_and_sub_agents_are_side_branches() {
        let home = tempfile::tempdir().unwrap();
        let day = home.path().join(".codex/sessions/2026/11/20");
        let meta =
            |source: &str| format!(r#"{{"type":"session_meta","payload":{{"id":"t","source":{source}}}}}"#);
        write(&day.join("rollout-a.jsonl"), &format!("{}\n", meta(r#""cli""#)));
        write(
            &day.join("rollout-b.jsonl"),
            &format!("{}\n", meta(r#"{"subagent":{"thread_spawn":{"parent_thread_id":"t"}}}"#)),
        );
        // Still being written: no complete first record yet.
        write(&day.join("rollout-c.jsonl"), r#"{"type":"session_meta","#);
        write(&day.join("rollout-d.jsonl.zst"), "");
        // Written before Codex recorded `session_meta`: the first record has no envelope.
        write(
            &day.join("rollout-e.jsonl"),
            "{\"id\":\"t\",\"timestamp\":\"2025-05-01T10:00:00Z\",\"instructions\":null}\n",
        );
        write(&day.join("notes.txt"), "");
        let found = adapter(&host(home.path())).reader.discover();
        let roles: Vec<(String, FileRole)> = found
            .files
            .iter()
            .map(|f| (f.path.file_name().unwrap().to_str().unwrap().to_owned(), f.role))
            .collect();
        assert_eq!(
            roles,
            [("rollout-a.jsonl".into(), FileRole::Main), ("rollout-b.jsonl".into(), FileRole::Sidechain)]
        );
        let mut failures: Vec<String> = found
            .failures
            .iter()
            .map(|(path, _)| path.file_name().unwrap().to_str().unwrap().to_owned())
            .collect();
        failures.sort();
        assert_eq!(failures, ["rollout-d.jsonl.zst", "rollout-e.jsonl"]);
    }

    #[test]
    fn archived_rollouts_are_read_as_archived_and_moves_are_traced_both_ways() {
        let home = tempfile::tempdir().unwrap();
        let codex = home.path().join(".codex");
        let name = "rollout-2026-11-20T08-28-47-01a1f812-8d57-7393-87df-7cfc4fefbfb3.jsonl";
        let meta = "{\"type\":\"session_meta\",\"payload\":{\"id\":\"t\",\"source\":\"cli\"}}\n";
        write(&codex.join("archived_sessions").join(name), meta);
        write(&codex.join("sessions/2026/11/21/rollout-b.jsonl"), meta);
        let adapter = adapter(&host(home.path()));
        let found = adapter.reader.discover();
        assert!(found.failures.is_empty(), "{:?}", found.failures);
        let archived: Vec<(String, bool)> = found
            .files
            .iter()
            .map(|f| (f.path.file_name().unwrap().to_str().unwrap().to_owned(), f.archived))
            .collect();
        assert_eq!(archived, [(name.to_owned(), true), ("rollout-b.jsonl".to_owned(), false)]);

        let day = codex.join("sessions/2026/11/20").join(name);
        assert_eq!(
            adapter.reader.moved_from(&codex.join("archived_sessions").join(name)),
            std::slice::from_ref(&day)
        );
        assert_eq!(adapter.reader.moved_from(&day), [codex.join("archived_sessions").join(name)]);
        // A name that carries no start date cannot say which day it came from.
        assert!(adapter.reader.moved_from(&codex.join("archived_sessions/rollout-x.jsonl")).is_empty());
        assert_eq!(adapter.reader.watch_roots(), [codex.join("sessions"), codex.join("archived_sessions")]);
    }

    #[test]
    fn codex_home_moves_the_sessions() {
        let elsewhere = tempfile::tempdir().unwrap();
        let host = HostEnv {
            home: PathBuf::from("/nonexistent"),
            vars: [("CODEX_HOME".into(), elsewhere.path().as_os_str().to_owned())].into(),
        };
        assert_eq!(
            adapter(&host).reader.watch_roots(),
            [elsewhere.path().join("sessions"), elsewhere.path().join("archived_sessions")]
        );
        assert_eq!(adapter(&host).reader.watch_files(), [elsewhere.path().join("session_index.jsonl")]);
    }
}
