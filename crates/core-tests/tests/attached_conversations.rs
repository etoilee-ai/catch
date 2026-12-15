//! An unused attached chat is source metadata, not another conversation to browse.
use std::io::Write;
use std::path::PathBuf;

use catch_domain::{FileRole, HostEnv};
use catch_engine::Engine;
use catch_store::{FileKey, NameQuery, Reader, Writer};
use serde_json::{Value, json};

struct Env {
    home: tempfile::TempDir,
    data: tempfile::TempDir,
}

impl Env {
    fn new() -> Self {
        let env = Self {
            home: tempfile::tempdir().expect("create isolated directory"),
            data: tempfile::tempdir().expect("create isolated directory"),
        };
        std::fs::write(env.home.path().join("AGENTS.md"), "QA project")
            .expect("isolated test operation succeeds");
        env
    }

    fn engine(&self) -> Engine {
        let host = HostEnv { home: self.home.path().into(), vars: Default::default() };
        Engine::new(
            Writer::open(self.data.path()).expect("isolated test operation succeeds"),
            catch_registry::adapters(&host),
            host,
        )
    }

    fn path(&self, id: &str) -> PathBuf {
        self.home.path().join(format!(".codex/sessions/2026/11/27/rollout-2026-11-27T00-00-00-{id}.jsonl"))
    }

    fn append(&self, id: &str, rows: &[Value]) {
        let path = self.path(id);
        std::fs::create_dir_all(path.parent().expect("session has a parent directory"))
            .expect("isolated test operation succeeds");
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .expect("isolated test operation succeeds");
        for row in rows {
            writeln!(file, "{row}").expect("isolated test operation succeeds");
        }
    }

    fn chat(&self, id: &str, attached: bool) {
        self.chat_in(id, attached, self.home.path());
    }

    fn chat_in(&self, id: &str, attached: bool, cwd: &std::path::Path) {
        self.append(
            id,
            &[json!({"type":"session_meta", "payload":{
                "id":id, "session_id":id, "source":"vscode", "thread_source":"user",
            "cwd":cwd, "attached_thread":attached,
                "forked_from_id":"parent", "history_mode":"paginated",
                "history_base":{"thread_id":"parent", "end_ordinal_exclusive":42}
            }})],
        );
        let path = self.home.path().join(".codex/session_index.jsonl");
        writeln!(
            std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(path)
                .expect("isolated test operation succeeds"),
            "{}",
            json!({"id":id, "thread_name":format!("QA {id}"), "updated_at":"2026-11-27T00:00:00Z"})
        )
        .expect("isolated test operation succeeds");
    }
}

#[test]
fn a_hidden_chat_follows_project_merges_before_its_first_message() {
    let env = Env::new();
    let a = env.home.path().join("project-a");
    let b = env.home.path().join("project-b");
    for project in [&a, &b] {
        std::fs::create_dir_all(project).expect("create isolated project");
        std::fs::write(project.join("AGENTS.md"), "QA project").expect("mark isolated project");
    }
    env.chat_in("unused-side", false, &a);
    env.chat_in("target", false, &b);
    env.append("target", &[user("Target project conversation")]);
    let mut engine = env.engine();
    engine.sync().expect("index projects before hiding the chat");
    assert_eq!(
        engine.reader().session("codex", "unused-side").expect("read chat").expect("visible chat").project_id,
        a.to_string_lossy()
    );
    // A source rewrite, like parser replay, preserves the assignment when cwd stays the same.
    let raw = std::fs::read_to_string(env.path("unused-side")).expect("read metadata");
    std::fs::write(
        env.path("unused-side"),
        raw.replace("\"attached_thread\":false", "\"attached_thread\":true"),
    )
    .expect("update isolated source metadata");
    engine.sync().expect("hide the attached chat");
    assert!(engine.reader().session("codex", "unused-side").expect("query hidden chat").is_none());
    drop(engine);
    let mut writer = Writer::open(env.data.path()).expect("open settings writer");
    writer.merge_project(&a.to_string_lossy(), &b.to_string_lossy()).expect("merge while the chat is hidden");
    drop(writer);
    let mut engine = env.engine();
    engine.sync().expect("finish the pending project merge while the chat is hidden");
    env.append("unused-side", &[user("First actual side question")]);
    engine.sync().expect("make the chat visible");
    let chat = engine.reader().session("codex", "unused-side").expect("read chat").expect("visible chat");
    assert_eq!(chat.project_id, b.to_string_lossy());
    assert!(engine.reader().projects().expect("read projects").iter().all(|p| p.id != a.to_string_lossy()));
    drop(engine);
}

fn user(text: &str) -> Value {
    json!({"type":"event_msg", "timestamp":"2026-11-27T00:00:00Z",
        "payload":{"type":"user_message", "message":text}})
}

fn reply(text: &str) -> Value {
    json!({"type":"response_item", "timestamp":"2026-11-27T00:01:00Z",
        "payload":{"type":"message", "role":"assistant", "content":[{"type":"output_text", "text":text}]}})
}

#[test]
fn attached_chats_wait_for_own_messages_and_reappear_on_append() {
    let env = Env::new();
    env.chat("unused-side", true);
    env.append("unused-side", &[json!({"type":"response_item", "payload":{
        "type":"message", "role":"user", "content":[{"type":"input_text", "text":"Side conversation boundary."}]
    }})]);
    env.chat("normal-fork", false);
    let mut engine = env.engine();
    assert!(engine.sync().expect("sync isolated records").failures.is_empty());
    let reader = Reader::open(env.data.path()).expect("isolated test operation succeeds");
    assert!(reader.session("codex", "unused-side").expect("isolated test operation succeeds").is_none());
    assert!(reader.session("codex", "normal-fork").expect("isolated test operation succeeds").is_some());
    assert_eq!(reader.sessions(None, None, true, 100).expect("isolated test operation succeeds").total, 1);
    assert_eq!(
        reader
            .projects()
            .expect("isolated test operation succeeds")
            .iter()
            .map(|p| p.session_count)
            .sum::<u32>(),
        1
    );
    assert!(reader.matching_sessions("unused-side").expect("isolated test operation succeeds").is_empty());
    assert!(
        reader
            .search_titles(&NameQuery::new("unused-side").expect("isolated test operation succeeds"), 100)
            .expect("isolated test operation succeeds")
            .0
            .is_empty()
    );
    env.append("unused-side", &[user("Actual side question"), reply("Actual answer")]);
    assert!(engine.sync().expect("sync isolated records").changed);
    let session = reader.session("codex", "unused-side").expect("read succeeds").expect("record exists");
    assert_eq!(session.turn_count, 1);
    assert_eq!(session.source_title.as_deref(), Some("QA unused-side"));
    assert_eq!(reader.sessions(None, None, false, 100).expect("isolated test operation succeeds").total, 2);
    assert!(!engine.sync().expect("sync isolated records").changed);
    drop(reader);
    drop(engine);
}

#[test]
fn archived_empty_sides_stay_hidden_after_source_removal_and_index_rebuild() {
    let env = Env::new();
    for id in ["unused-side", "reply-side", "image-side"] {
        env.chat(id, true);
    }
    env.append("reply-side", &[reply("Recorded answer")]);
    env.append(
        "image-side",
        &[json!({"type":"event_msg", "payload":{
            "type":"user_message", "message":"", "images":["data:image/png;base64,AA=="]
        }})],
    );
    let mut engine = env.engine();
    engine.sync().expect("sync isolated records");
    let archived = env.home.path().join(".codex/archived_sessions");
    std::fs::create_dir_all(&archived).expect("isolated test operation succeeds");
    for id in ["unused-side", "reply-side", "image-side"] {
        let path = env.path(id);
        std::fs::rename(&path, archived.join(path.file_name().expect("isolated test operation succeeds")))
            .expect("isolated test operation succeeds");
    }
    engine.sync().expect("sync isolated records");
    assert_eq!(
        engine.reader().sessions(None, None, true, 100).expect("isolated test operation succeeds").total,
        2
    );
    std::fs::remove_dir_all(env.home.path().join(".codex")).expect("isolated test operation succeeds");
    drop(engine);
    std::fs::remove_file(env.data.path().join("index.db")).expect("isolated test operation succeeds");
    let mut engine = env.engine();
    assert!(engine.sync().expect("sync isolated records").failures.is_empty());
    assert!(
        engine.reader().session("codex", "unused-side").expect("isolated test operation succeeds").is_none()
    );
    for id in ["reply-side", "image-side"] {
        assert!(
            engine.reader().session("codex", id).expect("read succeeds").expect("record exists").archived
        );
    }
    drop(engine);
}

#[test]
fn a_parser_upgrade_hides_an_already_indexed_empty_side_without_its_source() {
    let env = Env::new();
    env.chat("unused-side", true);
    let host = HostEnv { home: env.home.path().into(), vars: Default::default() };
    let adapters = catch_registry::adapters(&host);
    let source = adapters
        .iter()
        .find(|source| source.id.as_str() == "codex")
        .expect("isolated test operation succeeds");
    let file = catch_source::DiscoveredFile {
        path: env.path("unused-side"),
        role: FileRole::Main,
        modified: None,
        size: None,
        archived: false,
    };
    let batch = source.reader.read(&file, None).expect("read succeeds").expect("record exists");
    let records = batch.records;
    let mut writer = Writer::open(env.data.path()).expect("isolated test operation succeeds");
    writer
        .append(
            FileKey { agent: "codex", path: &env.path("unused-side").to_string_lossy() },
            FileRole::Main,
            &batch.cursor,
            &records,
            source.reader.strip_version(),
        )
        .expect("isolated test operation succeeds");
    let work = writer.reader().pending_index_work().expect("isolated test operation succeeds").remove(0);
    let mut legacy = source.parser.parse(&records[0]);
    legacy.requires_message = false;
    writer.apply_index(&work, &[(0, legacy)], 1).expect("isolated test operation succeeds");
    writer.reparse_on_parser_change("codex", 2).expect("isolated test operation succeeds");
    assert!(
        writer.reader().session("codex", "unused-side").expect("isolated test operation succeeds").is_some()
    );
    drop(writer);
    std::fs::remove_dir_all(env.home.path().join(".codex")).expect("isolated test operation succeeds");
    let mut engine = env.engine();
    assert_eq!(engine.sync().expect("sync isolated records").files_read, 0);
    assert!(
        engine.reader().session("codex", "unused-side").expect("isolated test operation succeeds").is_none()
    );
    let retained =
        engine.reader().records(work.file_id, work.version, 0).expect("isolated test operation succeeds");
    assert_eq!(retained.into_iter().map(|(_, line)| line).collect::<Vec<_>>(), records);
    assert!(!engine.sync().expect("sync isolated records").changed);
    drop(engine);
}
