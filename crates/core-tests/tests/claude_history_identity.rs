//! Replayed fork records keep one logical message without discarding the archived conversation.
use std::io::Write;
use std::path::PathBuf;

use catch_domain::{ChatHistory, ChatKind, HostEnv};
use catch_engine::{Engine, history};
use catch_source::SourceAdapter;
use catch_store::Writer;
use serde_json::{Value, json};

struct Env {
    // Close the store before removing its isolated source home and databases.
    engine: Engine,
    adapters: Vec<SourceAdapter>,
    root: tempfile::TempDir,
}

impl Env {
    fn new() -> Self {
        let root = tempfile::tempdir().expect("create isolated source home");
        let host = HostEnv { home: root.path().join("home"), ..Default::default() };
        let adapters = catch_registry::adapters(&host);
        let engine = Engine::new(
            Writer::open(&root.path().join("data")).expect("open isolated store"),
            catch_registry::adapters(&host),
            host,
        );
        Self { engine, adapters, root }
    }

    fn path(&self, file: &str) -> PathBuf {
        self.root.path().join("home/.claude/projects/demo").join(format!("{file}.jsonl"))
    }

    fn append(&self, file: &str, rows: &[Value]) {
        let path = self.path(file);
        std::fs::create_dir_all(path.parent().expect("source file has a parent"))
            .expect("create isolated source directory");
        let mut output = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .expect("open isolated source file");
        for row in rows {
            writeln!(output, "{row}").expect("append isolated source record");
        }
    }

    fn sync(&mut self) {
        assert!(self.engine.sync().expect("sync isolated source records").failures.is_empty());
    }

    fn read(&self, session: &str) -> ChatHistory {
        history::read(&self.adapters, self.engine.reader(), "claude-code", session)
            .expect("read isolated session history")
    }

    fn cached(&self, cache: &history::HistoryCache, session: &str) -> ChatHistory {
        cache
            .read_scoped(&self.adapters, self.engine.reader(), "claude-code", session, None)
            .expect("read cached isolated session history")
    }
}

fn message(kind: &str, uuid: &str, text: &str) -> Value {
    json!({"type":kind, "uuid":uuid, "parentUuid":null, "sessionId":"s",
        "timestamp":"2026-12-09T08:00:00Z", "cwd":"/qa/history-identity", "isSidechain":false,
        "message":{"role":kind, "content":[{"type":"text", "text":text}], "stop_reason":"end_turn"}})
}

fn conversation(session: &str) -> Vec<Value> {
    let mut rows: Vec<_> = [
        ("user", "u1", "First question"),
        ("assistant", "a1", "First answer"),
        ("user", "u2", "Latest question"),
        ("assistant", "a2", "Latest answer"),
    ]
    .into_iter()
    .map(|(kind, uuid, text)| message(kind, uuid, text))
    .collect();
    for index in 0..rows.len() {
        rows[index]["sessionId"] = json!(session);
        if index > 0 {
            rows[index]["parentUuid"] = rows[index - 1]["uuid"].clone();
        }
    }
    rows
}

fn assert_replay(history: &ChatHistory) {
    let messages: Vec<_> = history.entries.iter().map(|entry| entry.text.as_str()).collect();
    assert_eq!(messages, ["First question", "Updated first answer", "Latest question", "Latest answer"]);
}

#[test]
fn a_fork_replay_updates_the_first_position_in_full_cached_and_archived_history() {
    let mut env = Env::new();
    env.append("parent", &conversation("parent"));
    let mut fork = conversation("fork");
    for row in &mut fork {
        row["forkedFrom"] = json!({"sessionId":"parent", "messageUuid":row["uuid"]});
    }
    env.append("fork", &fork);
    env.sync();
    let cache = history::HistoryCache::default();
    let baseline = env.cached(&cache, "fork");
    assert_eq!(baseline.entries.len(), 4);
    let file = &env.engine.reader().session_files("claude-code", "fork").unwrap()[0];
    assert_eq!(baseline.entries[0].id, format!("{}/0/0", file.id));
    let mut replay = fork[1].clone();
    replay.as_object_mut().unwrap().remove("forkedFrom");
    replay["parentUuid"] = Value::Null;
    replay["message"]["content"][0]["text"] = json!("Updated first answer");
    env.append("fork", &[replay]);
    let full = env.read("fork");
    assert_replay(&full);
    for cached in [env.cached(&cache, "fork"), env.cached(&history::HistoryCache::default(), "fork")] {
        assert_eq!(serde_json::to_value(cached).unwrap(), serde_json::to_value(&full).unwrap());
    }
    assert_eq!(env.read("parent").entries.len(), 4);
    assert_eq!(env.read("parent").entries[1].text, "First answer");
    env.sync();
    std::fs::remove_file(env.path("fork")).unwrap();
    let archive = env.cached(&cache, "fork");
    assert!(!archive.source_available);
    assert_replay(&archive);
}

#[test]
fn a_later_file_updates_a_message_without_moving_it_to_the_end() {
    let mut env = Env::new();
    env.append("original", &conversation("s"));
    env.sync();
    env.append("copy", &[message("assistant", "a1", "Updated first answer")]);
    env.sync();
    assert_replay(&env.read("s"));
    for file in ["original", "copy"] {
        std::fs::remove_file(env.path(file)).unwrap();
    }
    assert_replay(&env.read("s"));
}

#[test]
fn recorded_write_time_selects_content_even_when_the_newer_copy_was_indexed_first() {
    let mut env = Env::new();
    let mut newer = message("assistant", "a1", "Updated first answer");
    newer["timestamp"] = json!("2026-12-09T08:01:00Z");
    env.append("newer", &[newer]);
    env.sync();
    env.append("original", &conversation("s"));
    env.sync();
    for archived in [false, true] {
        if archived {
            std::fs::remove_file(env.path("newer")).unwrap();
            std::fs::remove_file(env.path("original")).unwrap();
        }
        let history = env.read("s");
        assert_eq!(history.entries.len(), 4);
        let answer = history.entries.iter().find(|entry| entry.message_id.as_deref() == Some("a1")).unwrap();
        assert_eq!(answer.text, "Updated first answer");
    }
}

#[test]
fn identical_words_with_distinct_or_missing_native_ids_are_not_duplicates() {
    let mut env = Env::new();
    let mut rows = vec![message("user", "one", "Repeated words"), message("user", "two", "Repeated words")];
    for uuid in [Value::Null, json!(""), json!(" ")] {
        let mut row = message("user", "unused", "Repeated words");
        row["uuid"] = uuid;
        rows.extend([row.clone(), row]);
    }
    env.append("s", &rows);
    env.sync();
    assert_eq!(env.read("s").entries.len(), 8);
    std::fs::remove_file(env.path("s")).unwrap();
    assert_eq!(env.read("s").entries.len(), 8);
}

#[test]
fn replayed_prompts_keep_their_indexed_record_locations_in_full_cached_and_archived_history() {
    let mut env = Env::new();
    env.append("original", &conversation("s"));
    env.sync();
    let cache = history::HistoryCache::default();
    let first = env.cached(&cache, "s").entries[0].id.clone();
    let mut prompt = message("user", "u1", "First question");
    env.append("original", &[prompt.clone()]);
    let replay = env.cached(&cache, "s");
    let second = replay.entries[0].id.clone();
    assert_ne!(first, second);
    let value = serde_json::to_value(&replay.entries[0]).unwrap();
    assert_eq!(value["source_aliases"], json!([first]));
    env.sync();
    prompt["timestamp"] = json!("2026-12-09T08:01:00Z");
    env.append("copy", &[prompt]);
    env.sync();
    for archived in [false, true] {
        if archived {
            std::fs::remove_file(env.path("original")).unwrap();
            std::fs::remove_file(env.path("copy")).unwrap();
        }
        let full = env.read("s");
        assert_eq!(full.entries.len(), 4);
        let value = serde_json::to_value(&full.entries[0]).unwrap();
        let aliases = value["source_aliases"].as_array().expect("replayed prompt exposes source aliases");
        assert_eq!(aliases.len(), 2);
        assert!(aliases.contains(&json!(first)) && aliases.contains(&json!(second)));
        assert_eq!(
            serde_json::to_value(env.cached(&cache, "s")).unwrap(),
            serde_json::to_value(full).unwrap()
        );
    }
}

const PNG: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQilwCAAHAASCTVdflAAAAAElFTkSuQmCC";

fn image() -> Value {
    json!({"type":"image", "source":{"type":"base64", "media_type":"image/png", "data":PNG}})
}

#[test]
fn an_archived_image_replay_retains_the_verified_readable_copy() {
    for changed in [false, true] {
        let mut env = Env::new();
        let mut prompt = message("user", "u", "Inspect image");
        prompt["message"]["content"].as_array_mut().unwrap().push(image());
        env.append("original", &[prompt.clone()]);
        env.sync();
        if changed {
            prompt["message"]["content"][1]["source"]["data"] = json!(format!("{PNG}changed"));
        }
        env.append("copy", &[prompt]);
        env.sync();
        std::fs::remove_file(env.path("copy")).unwrap();
        let history = env.read("s");
        let images: Vec<_> = history.entries.iter().filter(|entry| entry.kind == ChatKind::Image).collect();
        assert_eq!(images.len(), if changed { 2 } else { 1 });
        let readable: Vec<_> = images.iter().filter(|entry| entry.detail_bytes > 0).collect();
        assert_eq!(readable.len(), 1, "an identical archived copy must not hide readable source bytes");
        let detail =
            history::detail(&env.adapters, env.engine.reader(), "claude-code", "s", &readable[0].id).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&detail.raw).unwrap()["data"], PNG);
        if changed {
            assert!(images.iter().any(|entry| entry.detail_bytes == 0));
        }
    }
}

#[test]
fn borrowing_a_readable_image_preserves_the_replayed_caption_owner() {
    for caption_in_replay in [false, true] {
        let mut env = Env::new();
        let mut reply = message("assistant", "a", "");
        reply["message"]["content"] = json!([image()]);
        if !caption_in_replay {
            reply["message"]["content"]
                .as_array_mut()
                .unwrap()
                .insert(0, json!({"type":"text", "text":"A caption"}));
        }
        env.append("original", &[reply.clone()]);
        env.sync();
        reply["message"]["content"] = if caption_in_replay {
            json!([{"type":"text", "text":"A caption"}, image()])
        } else {
            json!([image()])
        };
        env.append("copy", &[reply]);
        env.sync();
        let cache = history::HistoryCache::default();
        for removed in [None, Some("copy"), Some("original")] {
            if let Some(file) = removed {
                std::fs::remove_file(env.path(file)).unwrap();
            }
            let history = env.cached(&cache, "s");
            let caption = history.entries.iter().find(|entry| entry.kind == ChatKind::Assistant).unwrap();
            let image = history.entries.iter().find(|entry| entry.kind == ChatKind::Image).unwrap();
            assert_eq!(image.detail_bytes > 0, removed != Some("original"));
            assert_eq!(image.image.as_ref().unwrap().message_id.as_deref(), Some(caption.id.as_str()));
            assert_eq!(serde_json::to_value(&history).unwrap(), serde_json::to_value(env.read("s")).unwrap());
        }
    }
}

#[test]
fn a_caption_added_by_replay_stays_with_the_images_first_position() {
    let other_png =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZxkAAAAASUVORK5CYII=";
    for cross_file in [false, true] {
        for replay_image in [None, Some(PNG), Some(other_png)] {
            caption_position(cross_file, replay_image);
        }
    }
}

fn caption_position(cross_file: bool, replay_image: Option<&str>) {
    let mut env = Env::new();
    let mut reply = message("assistant", "a", "");
    reply["message"]["content"] = json!([image()]);
    env.append(
        "original",
        &[
            reply.clone(),
            message("user", "u2", "Following question"),
            message("assistant", "a2", "Following answer"),
        ],
    );
    env.sync();
    let cache = history::HistoryCache::default();
    env.cached(&cache, "s");
    reply["message"]["content"] = json!([{"type":"text", "text":"A caption"}]);
    if let Some(data) = replay_image {
        let mut block = image();
        block["source"]["data"] = json!(data);
        reply["message"]["content"].as_array_mut().expect("caption content is an array").push(block);
    }
    env.append(if cross_file { "copy" } else { "original" }, &[reply]);
    env.sync();
    let mut expected = vec!["A caption", "", "Following question", "Following answer"];
    if replay_image.is_some_and(|data| data != PNG) {
        expected.push("");
    }
    for archived in [false, true] {
        if archived {
            std::fs::remove_file(env.path("original")).expect("remove isolated original");
            if cross_file {
                std::fs::remove_file(env.path("copy")).expect("remove isolated replay");
            }
        }
        for history in [env.read("s"), env.cached(&cache, "s")] {
            assert_eq!(history.entries.iter().map(|entry| entry.text.as_str()).collect::<Vec<_>>(), expected);
            assert_eq!(history.entries[1].kind, ChatKind::Image);
            let images = history.entries.iter().filter(|entry| entry.kind == ChatKind::Image);
            for image in images {
                assert_eq!(image.detail_bytes > 0, !archived);
                assert_eq!(
                    image.image.as_ref().expect("image metadata").message_id.as_deref(),
                    Some(history.entries[0].id.as_str())
                );
            }
        }
    }
}

#[test]
fn inserting_a_caption_does_not_duplicate_replayed_images_or_tool_result_images() {
    for tool_result in [false, true] {
        let mut env = Env::new();
        let mut original = message("user", "u", "");
        original["message"]["content"] = if tool_result {
            json!([{"type":"tool_result", "tool_use_id":"read", "content":[image(), image()]}])
        } else {
            json!([image(), image()])
        };
        env.append("s", &[original.clone()]);
        env.sync();
        let cache = history::HistoryCache::default();
        env.cached(&cache, "s");
        let content = if tool_result {
            &mut original["message"]["content"][0]["content"]
        } else {
            &mut original["message"]["content"]
        };
        content.as_array_mut().unwrap().insert(0, json!({"type":"text", "text":"An added caption"}));
        env.append("s", &[original]);
        let history = env.cached(&cache, "s");
        assert_eq!(history.entries.iter().filter(|entry| entry.kind == ChatKind::Image).count(), 2);
    }
}

#[test]
fn replayed_images_keep_distinct_blocks_owners_and_verified_details() {
    let mut env = Env::new();
    let mut prompt = message("user", "u", "Inspect images");
    prompt["message"]["content"].as_array_mut().unwrap().extend([image(), image()]);
    let mut call = message("assistant", "a", "Inspecting");
    call["message"]["content"].as_array_mut().unwrap().push(json!({
        "type":"tool_use", "id":"read", "name":"Read", "input":{"file_path":"/qa/screen.png"}
    }));
    let mut result = message("user", "r", "");
    result["message"]["content"] = json!([{"type":"tool_result", "tool_use_id":"read", "content":[
        {"type":"text", "text":"Image result"}, image(), image()
    ]}]);
    let rows = [prompt, call, result];
    env.append("s", &rows);
    env.sync();
    let cache = history::HistoryCache::default();
    env.cached(&cache, "s");
    env.append("s", &rows);
    let full = env.cached(&cache, "s");
    assert_eq!(serde_json::to_value(&full).unwrap(), serde_json::to_value(env.read("s")).unwrap());
    assert_eq!(full.entries.len(), 7);
    let user = full.entries.iter().find(|entry| entry.kind == ChatKind::User).unwrap();
    let tool = full.entries.iter().find(|entry| entry.kind == ChatKind::Tool).unwrap();
    assert_eq!(tool.status, "completed");
    assert_eq!(tool.paths, ["/qa/screen.png"]);
    let images: Vec<_> = full.entries.iter().filter(|entry| entry.kind == ChatKind::Image).collect();
    assert_eq!(images.len(), 4);
    assert_eq!(images.iter().map(|entry| &entry.id).collect::<std::collections::HashSet<_>>().len(), 4);
    for entry in images {
        let metadata = entry.image.as_ref().unwrap();
        if metadata.tool_id.is_some() {
            assert_eq!(metadata.tool_id.as_deref(), Some(tool.id.as_str()));
        } else {
            assert_eq!(metadata.message_id.as_deref(), Some(user.id.as_str()));
        }
        let detail =
            history::detail(&env.adapters, env.engine.reader(), "claude-code", "s", &entry.id).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&detail.raw).unwrap()["data"], PNG);
    }
    // A text-only update must not detach images retained from an earlier copy of that message.
    env.append("s", &[message("user", "u", "Updated image caption")]);
    let updated = env.cached(&cache, "s");
    let user = updated.entries.iter().find(|entry| entry.kind == ChatKind::User).unwrap();
    assert_eq!(user.text, "Updated image caption");
    let user_images: Vec<_> = updated
        .entries
        .iter()
        .filter_map(|entry| entry.image.as_ref())
        .filter(|image| image.tool_id.is_none())
        .collect();
    assert_eq!(user_images.len(), 2);
    assert!(user_images.iter().all(|image| image.message_id.as_deref() == Some(user.id.as_str())));
    env.sync();
    std::fs::remove_file(env.path("s")).unwrap();
    let archived = env.cached(&cache, "s");
    let images: Vec<_> = archived.entries.iter().filter(|entry| entry.kind == ChatKind::Image).collect();
    assert_eq!(images.len(), 4, "tool and prompt image replays keep one copy in archive fallback");
    assert!(images.iter().all(|entry| entry.detail_bytes == 0));
}

#[test]
fn a_verified_child_merges_only_its_own_copies_of_a_shared_uuid() {
    let mut env = Env::new();
    env.append("s", &[message("user", "shared", "Parent input")]);
    let mut child = message("user", "shared", "Child input");
    child["isSidechain"] = json!(true);
    child["agentId"] = json!("worker");
    env.append("s/subagents/agent-worker", &[child.clone()]);
    child["message"]["content"][0]["text"] = json!("Updated child input");
    env.append("s/subagents/agent-worker", &[child]);
    env.sync();
    let cache = history::HistoryCache::default();
    for archived in [false, true] {
        if archived {
            std::fs::remove_file(env.path("s")).unwrap();
            std::fs::remove_file(env.path("s/subagents/agent-worker")).unwrap();
        }
        assert_eq!(env.cached(&cache, "s").entries[0].text, "Parent input");
        let branch = cache
            .read_scoped(&env.adapters, env.engine.reader(), "claude-code", "s", Some("worker"))
            .unwrap();
        assert_eq!(branch.entries.len(), 1);
        assert_eq!(branch.entries[0].text, "Updated child input");
    }
}
