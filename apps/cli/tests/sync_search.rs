//! Runs the `catch` binary over the recorded Claude Code fixtures: the whole chain from session
//! files to search results, and the writer lock between processes.

use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::time::{SystemTime, UNIX_EPOCH};

use catch_domain::{
    Cursor, DirLevel, Event, FileRole, Fingerprint, GitEntry, HostEnv, Observation, ObservationStatus,
    ParsedRecord,
};
use catch_store::{FileKey, Reader, Writer};
use serde_json::json;

struct Env {
    home: tempfile::TempDir,
    data: tempfile::TempDir,
    claude: PathBuf,
}

impl Env {
    fn new() -> Self {
        let claude = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/claude-code/2.1.328");
        Self {
            home: tempfile::tempdir().expect("temp dir"),
            data: tempfile::tempdir().expect("temp dir"),
            claude,
        }
    }

    fn catch(&self, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_catch"))
            .args(args)
            .env("HOME", self.home.path())
            .env("USERPROFILE", self.home.path())
            .env("CATCH_DATA_DIR", self.data.path())
            .env("CLAUDE_CONFIG_DIR", &self.claude)
            .env("CODEX_HOME", self.home.path().join(".codex"))
            .output()
            .expect("the catch binary runs")
    }
}

fn stdout(output: &Output) -> String {
    assert!(output.status.success(), "stderr: {}", String::from_utf8_lossy(&output.stderr));
    String::from_utf8(output.stdout.clone()).expect("UTF-8 output")
}

/// What a command that found nothing printed: it exits with 1, apart from both success and error
/// (ADR-0015 §5).
fn nothing_found(output: &Output) -> String {
    assert_eq!(output.status.code(), Some(1), "stderr: {}", String::from_utf8_lossy(&output.stderr));
    String::from_utf8(output.stdout.clone()).expect("UTF-8 output")
}

/// What an error said: it exits with 2 and prints nothing on stdout (ADR-0015 §5).
fn error(output: &Output) -> String {
    assert_eq!(output.status.code(), Some(2));
    assert!(output.stdout.is_empty());
    String::from_utf8(output.stderr.clone()).expect("UTF-8 output")
}

#[test]
fn sync_then_search_finds_the_users_words() {
    let env = Env::new();
    let first = stdout(&env.catch(&["sync"]));
    assert!(first.starts_with("read 2 of 2 session files (0 rewritten)"), "{first}");
    assert!(first.contains("claude-code: 2 files, 1 sessions, 0 records of unknown types"), "{first}");

    let again = stdout(&env.catch(&["sync"]));
    assert!(again.starts_with("read 0 of 2 session files"), "{again}");

    let found = stdout(&env.catch(&["search", "结论"]));
    assert!(found.contains("把结论整理成一份 md 文件，我转给同事"), "{found}");
    assert!(
        found.contains("claude-code  (pending project grouping)  4f6a2b1e-1d3c-4e8a-9b7f-2c5d8e0a1b3c"),
        "{found}"
    );

    // What the sub-agent was told and said is not the conversation's.
    let sub = nothing_found(&env.catch(&["search", "single", "word"]));
    assert!(sub.starts_with("no prompt or reply contains any of"), "{sub}");
}

#[test]
fn sync_recovers_automatic_titles_from_sources_archived_before_titles_were_kept() {
    let env = Env::new();
    let host = HostEnv {
        home: env.home.path().to_owned(),
        vars: [("CLAUDE_CONFIG_DIR".into(), env.claude.as_os_str().to_owned())].into(),
    };
    let adapter = catch_registry::adapters(&host)
        .into_iter()
        .find(|adapter| adapter.id.as_str() == "claude-code")
        .unwrap();
    let file = adapter.reader.discover().files.into_iter().find(|file| file.role == FileRole::Main).unwrap();
    let batch = adapter.reader.read(&file, None).unwrap().unwrap();
    let records: Vec<_> = batch
        .records
        .into_iter()
        .map(|record| {
            let mut parsed: serde_json::Value = serde_json::from_str(&record).unwrap();
            if parsed["type"] == "ai-title" {
                parsed["aiTitle"] = catch_source::stripped(&parsed["aiTitle"]);
            }
            parsed.to_string()
        })
        .collect();
    let path = file.path.to_string_lossy();
    let key = FileKey { agent: "claude-code", path: &path };
    let mut writer = Writer::open(env.data.path()).unwrap();
    writer.append(key, file.role, &batch.cursor, &records, 5).unwrap();
    drop(writer);

    let report = stdout(&env.catch(&["sync"]));
    assert!(report.starts_with("read 2 of 2 session files (1 rewritten)"), "{report}");
    let reader = Reader::open(env.data.path()).unwrap();
    let session = reader.session(key.agent, "4f6a2b1e-1d3c-4e8a-9b7f-2c5d8e0a1b3c").unwrap().unwrap();
    assert_eq!(session.source_title.as_deref(), Some("Catch-playground #4 开工计划"));
    assert_eq!(reader.file(key).unwrap().unwrap().record_count, records.len() as u64);
    drop(reader);
    let again = stdout(&env.catch(&["sync"]));
    assert!(again.starts_with("read 0 of 2 session files"), "{again}");
}

#[test]
fn sync_recovers_a_manual_title_from_parser_three_without_the_source_file() {
    let mut env = Env::new();
    env.claude = env.home.path().join(".claude");
    let path = env.claude.join("projects/example/gone.jsonl");
    let key = FileKey { agent: "claude-code", path: &path.to_string_lossy() };
    let words = "Investigate the title change";
    let title = "Review notes";
    let records = [
        json!({"type": "user", "sessionId": "gone", "message": {"content": words}}).to_string(),
        json!({"type": "custom-title", "sessionId": "gone", "customTitle": title}).to_string(),
    ];
    let cursor = Cursor {
        offset: 1,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
        size: 1,
        modified: 0,
        compressed: false,
    };
    let mut writer = Writer::open(env.data.path()).unwrap();
    writer.reparse_on_parser_change(key.agent, 3).unwrap();
    writer.append(key, FileRole::Main, &cursor, &records, 5).unwrap();
    let work = writer.reader().pending_index_work().unwrap().remove(0);
    let prompt = ParsedRecord {
        session_id: Some("gone".into()),
        events: vec![Event::Prompt { text: words.into() }],
        ..Default::default()
    };
    let silent_title = ParsedRecord { session_id: Some("gone".into()), ..Default::default() };
    writer.apply_index(&work, &[(0, prompt), (1, silent_title)], 2).unwrap();
    assert!(writer.reader().session(key.agent, "gone").unwrap().unwrap().source_title.is_none());
    drop(writer);

    let report = stdout(&env.catch(&["sync"]));
    assert!(report.starts_with("read 0 of 0 session files (0 rewritten)"), "{report}");
    let reader = Reader::open(env.data.path()).unwrap();
    let session = reader.session(key.agent, "gone").unwrap().unwrap();
    assert_eq!(session.source_title.as_deref(), Some(title));
    assert_eq!(session.first_prompt.as_deref(), Some(words));
    assert_eq!(session.turn_count, 1);
    assert_eq!(reader.file(key).unwrap().unwrap().version, work.version);
}

#[test]
fn a_conversation_prints_as_context_for_another_agent() {
    let env = Env::new();
    stdout(&env.catch(&["sync"]));
    let session = "4f6a2b1e-1d3c-4e8a-9b7f-2c5d8e0a1b3c";
    let output = env.catch(&["context", "claude-code", session, "--language", "en"]);
    let context = stdout(&output);
    assert!(context.starts_with("# Continuing this conversation\n\n- Source: Claude Code\n"), "{context}");
    assert!(context.contains("> 把结论整理成一份 md 文件，我转给同事"), "{context}");
    // Even with nothing masked, the user is asked to check the text before pasting it.
    let notice = String::from_utf8_lossy(&output.stderr);
    assert_eq!(notice, "catch: 0 secrets masked. Check before pasting.\n");
    let zh = env.catch(&["context", "claude-code", session]);
    assert_eq!(String::from_utf8_lossy(&zh.stderr), "catch: 已打码 0 处，粘贴前请检查\n");
    let unknown = error(&env.catch(&["context", "claude-code", "no-such-session"]));
    assert!(unknown.contains("claude-code has no conversation"), "{unknown}");
}

#[test]
fn a_search_hit_is_read_whole_by_its_number() {
    let env = Env::new();
    stdout(&env.catch(&["sync"]));
    let session = "4f6a2b1e-1d3c-4e8a-9b7f-2c5d8e0a1b3c";
    let found = stdout(&env.catch(&["search", "结论"]));
    let number = found
        .lines()
        .find_map(|line| line.trim_start().strip_prefix('#')?.split_once(' '))
        .map(|(number, _)| number.to_owned())
        .unwrap_or_else(|| panic!("a numbered hit: {found}"));
    let read = stdout(&env.catch(&["messages", "claude-code", session, "--around", &number]));
    assert!(read.starts_with("claude-code  "), "{read}");
    assert!(read.contains(&format!("\n#{number}  ")), "{read}");
    assert!(read.contains("\n  把结论整理成一份 md 文件，我转给同事"), "{read}");
    let missing = error(&env.catch(&["messages", "claude-code", session, "--around", "99"]));
    assert!(missing.contains("has no message 99: its messages are numbered 1 to"), "{missing}");
    let unknown = error(&env.catch(&["messages", "claude-code", "no-such-session"]));
    assert!(unknown.contains("claude-code has no conversation"), "{unknown}");
}

#[test]
fn artifacts_list_the_documents_the_agent_wrote_but_not_code() {
    let env = Env::new();
    stdout(&env.catch(&["sync"]));
    let listed = stdout(&env.catch(&["artifacts"]));
    // The recorded session wrote this document in its scratchpad; the test machine never had it.
    assert!(listed.contains("Document  /tmp/claude-0/-home-user/4f6a2b1e-1d3c-4e8a-9b7f-2c5d8e0a1b3c/scratchpad/开工计划评审意见.md  (moved or deleted)"), "{listed}");
    assert!(!listed.contains("lib.rs"), "{listed}");
    assert!(listed.contains("edit-probe.txt"), "plain text documents are artifacts: {listed}");
    assert_eq!(listed.lines().count(), 2, "{listed}");
}

/// The recorded session ran on Linux: no Windows path spells the files it wrote.
#[cfg(unix)]
#[test]
fn a_file_lists_the_conversations_whose_write_tools_wrote_it() {
    let env = Env::new();
    stdout(&env.catch(&["sync"]));
    let lib = "/home/user/catch-playground/crates/sources/claude-code/src/lib.rs";
    let listed = stdout(&env.catch(&["file", lib]));
    // The project between agent and conversation depends on whether the recorded directory
    // exists on the machine running the test.
    let lines: Vec<_> = listed.lines().collect();
    assert_eq!(lines.len(), 4, "{listed}");
    assert!(lines[0].starts_with("2026-11-19 20:17Z  claude-code  "), "{listed}");
    assert!(lines[0].ends_with("  4f6a2b1e-1d3c-4e8a-9b7f-2c5d8e0a1b3c"), "{listed}");
    assert_eq!(
        lines[1..],
        [
            "  Catch-playground #4 开工计划",
            "  2026-11-19 20:17Z  modified",
            "    after you said: 把结论整理成一份 md 文件，我转给同事"
        ]
    );
    let spelled = stdout(
        &env.catch(&["file", "/home/user/catch-playground/crates/x/../sources/./claude-code/src/lib.rs"]),
    );
    assert_eq!(spelled, listed);

    // The write created the file over a blank line, as Claude Code recorded it.
    let diff = stdout(&env.catch(&["file", "--diff", lib]));
    let shown: Vec<_> = diff.lines().collect();
    assert_eq!(shown[..4], lines[..], "{diff}");
    assert_eq!(shown.len(), 4 + 1 + 105, "{diff}");
    assert_eq!(
        shown[4..7],
        [
            "    @@ -1,1 +1,105 @@",
            "    +//! Claude Code sessions: `<config>/projects/<encoded cwd>/<session id>.jsonl`, with sub-agent runs",
            "    +//! in `<session id>/subagents/agent-<id>.jsonl` (older versions: `agent-<id>.jsonl` beside the",
        ]
    );
    assert_eq!(shown[109], "    +}");

    let none = nothing_found(&env.catch(&["file", "/home/user/catch-playground/README.md"]));
    assert!(
        none.starts_with(
            "no write tool of your agents reported writing /home/user/catch-playground/README.md"
        )
    );
}

/// The recorded session ran on Linux: no Windows path spells the files it wrote.
#[cfg(unix)]
#[test]
fn a_file_lists_what_its_other_worktrees_wrote_apart() {
    let env = Env::new();
    stdout(&env.catch(&["sync"]));
    // A worktree of the repository the recorded session wrote in.
    let worktree = "/home/user/catch-playground/.claude/worktrees/x";
    let level = DirLevel {
        dir: worktree.into(),
        git: Some(GitEntry::Linked { common_dir: Some("/home/user/catch-playground/.git".into()) }),
        markers: Vec::new(),
        remote: None,
        remote_unread: None,
    };
    let status = ObservationStatus::Resolved;
    let observed =
        Observation { cwd: worktree.into(), status, levels: vec![level], issue: None, needs_recheck: false };
    Writer::open(env.data.path()).unwrap().put_observation(&observed, 1).unwrap();

    let lib = "crates/sources/claude-code/src/lib.rs";
    let listed = stdout(&env.catch(&["file", &format!("{worktree}/{lib}")]));
    let lines: Vec<_> = listed.lines().collect();
    assert_eq!(lines.len(), 7, "{listed}");
    assert_eq!(
        lines[0],
        format!(
            "no write tool of your agents reported writing {worktree}/{lib}; Catch does not see changes made by shell commands, scripts or by hand"
        )
    );
    assert_eq!(lines[1], "");
    assert_eq!(lines[2], format!("in another worktree: /home/user/catch-playground/{lib}"));
    assert!(lines[3].ends_with("  4f6a2b1e-1d3c-4e8a-9b7f-2c5d8e0a1b3c"), "{listed}");
}

#[test]
fn sync_refuses_while_another_process_writes() {
    let env = Env::new();
    let held = catch_store::Writer::open(env.data.path()).unwrap();
    let stderr = error(&env.catch(&["sync"]));
    assert!(stderr.contains("another Catch process is writing"), "{stderr}");
    drop(held);
    stdout(&env.catch(&["sync"]));
}

#[test]
fn search_before_any_sync_says_what_to_do() {
    let env = Env::new();
    let stderr = error(&env.catch(&["search", "anything"]));
    assert!(stderr.contains("run `catch sync`"), "{stderr}");
}

#[test]
fn a_search_says_what_it_left_out_or_did_not_search_and_when_each_source_was_read_in_full() {
    let env = Env::new();
    let now = || i64::try_from(SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis()).unwrap();
    let before = now();
    stdout(&env.catch(&["sync"]));
    let after = now();
    let mut writer = Writer::open(env.data.path()).unwrap();
    // `catch sync` stores when it read every file of each agent; neither agent failed here.
    let reads = writer.reader().complete_reads().unwrap();
    assert!(reads.len() == 2 && reads.values().all(|at| (before..=after).contains(at)), "{reads:?}");
    writer.record_complete_reads(["claude-code", "codex"], 1_796_660_000_000).unwrap();
    let session =
        env.claude.join("projects").join("-home-user").join("4f6a2b1e-1d3c-4e8a-9b7f-2c5d8e0a1b3c.jsonl");
    let path = session.to_string_lossy();
    let key = FileKey { agent: "claude-code", path: &path };
    assert!(writer.reader().file(key).unwrap().is_some());
    writer.set_archived(key, true).unwrap();
    writer.exclude_dir(&env.home.path().join("private").to_string_lossy(), 1).unwrap();
    drop(writer);

    // Nothing shown matches, which is not the same as nothing matching.
    let output = env.catch(&["search", "结论"]);
    assert_eq!(nothing_found(&output), "");
    let synced = "catch: last complete sync: claude-code 2026-12-07 16:13Z, codex 2026-12-07 16:13Z\n";
    let excluded =
        "catch: conversations in the directory you excluded are not searched: Catch keeps nothing from it\n";
    assert_eq!(
        String::from_utf8_lossy(&output.stderr),
        format!("catch: 1 conversation that matches is archived or in a project you hid\n{excluded}{synced}")
    );
    let output = env.catch(&["--json", "search", "结论"]);
    let found: serde_json::Value = serde_json::from_str(&nothing_found(&output)).unwrap();
    let at = "2026-12-07T16:13:20.000Z";
    let sources = json!([
        { "agent": "claude-code", "last_complete_sync": at },
        { "agent": "codex", "last_complete_sync": at },
    ]);
    assert_eq!(
        found,
        json!({ "hits": [], "left_out": 1, "excluded_directories": 1, "masked": 0, "sources": sources })
    );

    let none = env.catch(&["search", "nowhere"]);
    assert!(nothing_found(&none).starts_with("no prompt or reply contains any of: nowhere"));
    assert_eq!(String::from_utf8_lossy(&none.stderr), format!("{excluded}{synced}"));
}

#[test]
fn a_sync_backs_up_the_data_it_wrote() {
    let env = Env::new();
    assert_eq!(catch_store::restorable_backup(env.data.path()).unwrap(), None);
    stdout(&env.catch(&["sync"]));
    assert!(catch_store::restorable_backup(env.data.path()).unwrap().is_some(), "ADR-0008: a backup a day");
}

#[test]
fn a_failed_backup_leaves_the_cli_sync_successful_and_searchable() {
    let env = Env::new();
    std::fs::write(env.data.path().join("backups"), "prevents directory creation").unwrap();
    let output = env.catch(&["sync"]);
    assert!(stdout(&output).contains("new records"));
    assert!(String::from_utf8_lossy(&output.stderr).contains("could not back up Catch's data"));
    let reader = catch_store::Reader::open(env.data.path()).unwrap();
    assert!(!reader.projects().unwrap().is_empty());
}
