//! Stores with conversations in them, for the engine's own tests.

use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use catch_domain::{Cursor, Event, FileRole, Fingerprint, HostEnv, ParsedRecord};
use catch_source::{DiscoveredFile, Discovery, ReadBatch, RecordStream, SourceParser, SourceReader};
use catch_store::{FileKey, Writer};

use crate::Engine;

/// Archives and indexes one conversation per (session id, working directory), one file each.
pub fn add(writer: &mut Writer, sessions: &[(&str, &Path)]) {
    for (session_id, _) in sessions {
        let path = format!("/{session_id}.jsonl");
        let key = FileKey { agent: "claude-code", path: &path };
        writer.append(key, FileRole::Main, &cursor(), &["{}".to_owned()], 1).unwrap();
    }
    index(writer, sessions);
}

/// Archives and indexes a conversation of `records`, one archived line each, in a file of its own.
pub fn add_records(writer: &mut Writer, session_id: &str, records: &[ParsedRecord]) {
    let path = format!("/{session_id}.jsonl");
    let key = FileKey { agent: "claude-code", path: &path };
    writer.append(key, FileRole::Main, &cursor(), &vec!["{}".to_owned(); records.len()], 1).unwrap();
    for work in writer.reader().pending_index_work().unwrap() {
        let parsed: Vec<_> = (work.from_seq..).zip(records.iter().cloned()).collect();
        let next = work.from_seq + parsed.len() as u64;
        writer.apply_index(&work, &parsed, next).unwrap();
    }
}

fn cursor() -> Cursor {
    Cursor {
        offset: 1,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
        size: 1,
        modified: 0,
        compressed: false,
    }
}

/// Indexes what the archive holds of `sessions` and the index lacks, as a sync would.
pub fn index(writer: &mut Writer, sessions: &[(&str, &Path)]) {
    for work in writer.reader().pending_index_work().unwrap() {
        let (session_id, cwd) = sessions
            .iter()
            .find(|(id, _)| {
                let path = format!("/{id}.jsonl");
                let key = FileKey { agent: "claude-code", path: &path };
                writer.reader().file(key).unwrap().is_some_and(|file| file.id == work.file_id)
            })
            .expect("an archived conversation");
        let record = ParsedRecord {
            session_id: Some((*session_id).to_owned()),
            at: Some(1),
            cwd: Some(cwd.to_string_lossy().into_owned()),
            events: vec![Event::Prompt { text: format!("prompt of {session_id}") }],
            ..Default::default()
        };
        writer.apply_index(&work, &[(0, record)], 1).unwrap();
    }
}

pub fn host(home: &Path) -> HostEnv {
    HostEnv { home: home.to_path_buf(), vars: Default::default() }
}

pub fn engine(data: &Path, home: &Path) -> Engine {
    Engine::new(Writer::open(data).unwrap(), Vec::new(), host(home))
}

/// `base` joined with each segment, so paths use the platform's separator.
pub fn at(base: &Path, segments: &[&str]) -> PathBuf {
    segments.iter().fold(base.to_path_buf(), |path, segment| path.join(segment))
}

/// Writes `text` to `path`, creating its directories.
pub fn touch(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// The project a conversation of the test agent is in.
pub fn project_of(engine: &Engine, session_id: &str) -> String {
    engine.reader().session("claude-code", session_id).unwrap().unwrap().project_id
}

pub fn dir(home: &Path, name: &str) -> PathBuf {
    let dir = home.join(name);
    std::fs::create_dir_all(dir.join(".git")).unwrap();
    dir
}

/// The instruction files represented by the default contract fixtures.
pub const INSTRUCTION_FILES: &[&str] = &["AGENTS.md", "CLAUDE.md"];

/// An installation that names nothing on this machine, for adapters made in tests.
pub const SETUP: catch_source::AgentSetup = catch_source::AgentSetup {
    config_variable: "CATCH_TEST_AGENT_HOME",
    default_config_directory: ".catch-test-agent",
    session_folders: &[],
    skills_folder: "skills",
    instruction_files: &[],
    project_marker_dirs: &[],
    cli: catch_source::cli::AgentCli {
        program: "catch-test-agent",
        override_variable: "CATCH_TEST_AGENT_PATH",
        cmd_shim: false,
        native_npm_package: None,
    },
    legacy_cli_override: None,
    install_url: "",
    sign_in_url: "",
    chat: None,
};

pub fn agent_info(id: &str, name: &str, can_resume: bool) -> catch_domain::AgentInfo {
    catch_domain::AgentInfo {
        id: catch_domain::AgentId(id.into()),
        name: name.into(),
        can_resume,
        session_folders: Vec::new(),
        install_url: String::new(),
        sign_in_url: String::new(),
    }
}

/// Files named by their session, each a full batch of records whose time is the file's,
/// all run in the working directory `.1` when given.
pub struct Files(pub Vec<(&'static str, u64)>, pub Option<String>);

impl SourceReader for Files {
    fn discover(&self) -> Discovery {
        let files = self.0.iter().map(|(session, secs)| DiscoveredFile {
            size: None,
            path: PathBuf::from(format!("/{session}.jsonl")),
            role: FileRole::Main,
            modified: Some(UNIX_EPOCH + Duration::from_secs(*secs)),
            archived: false,
        });
        Discovery { files: files.collect(), failures: Vec::new() }
    }

    fn open(
        &self,
        file: &DiscoveredFile,
        cursor: Option<&Cursor>,
    ) -> io::Result<Option<Box<dyn RecordStream + '_>>> {
        if cursor.is_some() {
            return Ok(None);
        }
        let (session, secs) = self.0.iter().find(|(s, _)| file.path.ends_with(format!("{s}.jsonl"))).unwrap();
        let fingerprint = Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 };
        let cwd = self.1.as_deref().unwrap_or("-");
        Ok(Some(
            ReadBatch {
                records: vec![format!("{session} {secs} {cwd}"); crate::BATCH_RECORDS],
                cursor: Cursor { offset: 1, fingerprint, size: 1, modified: 0, compressed: false },
                rewritten: false,
            }
            .into_stream(),
        ))
    }

    fn strip_version(&self) -> u32 {
        1
    }

    fn watch_roots(&self) -> Vec<PathBuf> {
        Vec::new()
    }
}

pub struct Prompts;

impl SourceParser for Prompts {
    fn parse_version(&self) -> u32 {
        1
    }

    fn parse(&self, record: &str) -> ParsedRecord {
        let mut fields = record.splitn(3, ' ');
        let (session, secs, cwd) = (fields.next().unwrap(), fields.next().unwrap(), fields.next().unwrap());
        ParsedRecord {
            session_id: Some(session.into()),
            at: Some(secs.parse::<i64>().unwrap() * 1000),
            cwd: (cwd != "-").then(|| cwd.to_owned()),
            events: vec![Event::Prompt { text: "a prompt".into() }],
            ..Default::default()
        }
    }
}

/// A Claude Code adapter over `reader` and `parser`.
pub fn adapter(
    reader: impl SourceReader + 'static,
    parser: impl SourceParser + 'static,
) -> catch_source::SourceAdapter {
    catch_source::SourceAdapter {
        id: catch_domain::AgentId("claude-code".into()),
        name: "Claude Code".into(),
        reader: Box::new(reader),
        parser: Box::new(parser),
        resume: None,
        setup: SETUP,
    }
}
