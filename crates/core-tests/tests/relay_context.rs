//! A handoff's carried context is read in the conversation but never counted as the user's words,
//! including handoffs indexed before Catch told the two apart and whose source files are gone.

use std::path::Path;

use catch_domain::{AgentInfo, ChatKind, Cursor, Event, FileRole, Fingerprint, HostEnv, Language};
use catch_engine::{Engine, context, history, prompts};
use catch_store::{FileKey, PromptChoice, Writer};
use serde_json::Value;

const CONTEXT: &str = "# 接着这个对话继续\n\n用户：修复登录页在 Safari 上的白屏\n\nAgent：已改用 flex 布局";

/// A real Claude Code ACP prompt record carrying `text`, as the handoff's target agent stores it.
fn prompt_record(text: &str) -> Option<String> {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/claude-code/2.1.330/projects/example-demo/session-format.jsonl");
    let lines = std::fs::read_to_string(fixture).ok()?;
    let mut record: Value = serde_json::from_str(lines.lines().next()?).ok()?;
    record["message"]["content"] = text.into();
    Some(record.to_string())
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

#[test]
fn replaying_an_old_handoff_keeps_its_context_readable_and_out_of_the_users_words() {
    for choice in [PromptChoice::Marked, PromptChoice::Removed] {
        let home = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        let host = HostEnv { home: home.path().to_owned(), vars: Default::default() };
        let adapters = catch_registry::adapters(&host);
        let source = adapters.iter().find(|source| source.id.as_str() == "claude-code").unwrap();
        let marker = r#"<!-- catch-relay:v1 {"agent":"codex","session_id":"source-1"} -->"#;
        let records = vec![prompt_record(&format!("{marker}\n{CONTEXT}")).unwrap()];
        let path = home.path().join(".claude/projects/demo/gone.jsonl");
        assert!(!path.exists());
        let mut writer = Writer::open(data.path()).unwrap();
        writer
            .append(
                FileKey { agent: "claude-code", path: &path.to_string_lossy() },
                FileRole::Main,
                &cursor(),
                &records,
                source.reader.strip_version(),
            )
            .unwrap();
        let mut work = writer.reader().pending_index_work().unwrap().remove(0);
        // The previous parser kept the relay and made its whole body the user's prompt.
        let mut legacy = source.parser.parse(&records[0]);
        let session = legacy.session_id.clone().unwrap();
        legacy.events = vec![
            Event::Relay { agent: "codex".into(), session_id: "source-1".into() },
            Event::Prompt { text: CONTEXT.into() },
        ];
        // A migration marks indexed versions stale. Seed the previous parser's rows in that state.
        work.version = -1;
        writer.apply_index(&work, &[(0, legacy)], 1).unwrap();
        let old = prompts::my_prompts(writer.reader()).unwrap().prompts[0].sentence.clone();
        writer.set_prompt_choice(std::slice::from_ref(&old), choice).unwrap();
        let choices = writer.reader().prompt_choices().unwrap();
        let relays = writer.reader().chat_relays().unwrap();
        assert_eq!(relays.len(), 1);

        let mut engine = Engine::new(writer, catch_registry::adapters(&host), host.clone());
        let report = engine.sync().unwrap();
        assert_eq!(report.files_read, 0);
        assert!(report.failures.is_empty());
        let check = |engine: &Engine| {
            let reader = engine.reader();
            assert!(prompts::my_prompts(reader).unwrap().prompts.is_empty());
            assert!(reader.search("白屏", 10).unwrap().is_empty());
            let listed = reader.session("claude-code", &session).unwrap().unwrap();
            assert_eq!((listed.first_prompt, listed.turn_count), (None, 0));
            assert_eq!(reader.chat_relays().unwrap(), relays);
            assert_eq!(reader.prompt_choices().unwrap(), choices);
            assert_eq!(reader.records(work.file_id, 1, 0).unwrap(), [(0, records[0].clone())]);
            let history = history::read(&adapters, reader, "claude-code", &session).unwrap();
            let shown: Vec<_> =
                history.entries.iter().map(|entry| (entry.kind.clone(), entry.text.as_str())).collect();
            assert_eq!(shown, [(ChatKind::Context, CONTEXT)]);
            // A further handoff still carries the task this conversation continued.
            let agents: Vec<AgentInfo> = adapters.iter().map(catch_source::SourceAdapter::info).collect();
            let next = context::session_context(reader, &agents, "claude-code", &session, Language::Zh);
            assert!(
                next.unwrap().markdown.contains("## 接力带来的上下文\n\n> # 接着这个对话继续\n>\n> 用户：")
            );
        };
        check(&engine);
        drop(engine);

        let mut engine =
            Engine::new(Writer::open(data.path()).unwrap(), catch_registry::adapters(&host), host.clone());
        engine.sync().unwrap();
        check(&engine);
        drop(engine);
        data.close().unwrap();
        home.close().unwrap();
    }
}

#[test]
fn a_handoff_names_the_conversation_by_the_instruction_the_user_added() {
    let home = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let host = HostEnv { home: home.path().to_owned(), vars: Default::default() };
    let adapters = catch_registry::adapters(&host);
    let source = adapters.iter().find(|source| source.id.as_str() == "claude-code").unwrap();
    let text = catch_source::relay::wrap("codex", "source-1", CONTEXT, "再补一个 Safari 的回归测试").unwrap();
    let record = prompt_record(&text).unwrap();
    let mut writer = Writer::open(data.path()).unwrap();
    writer
        .append(
            FileKey { agent: "claude-code", path: "/gone/handoff.jsonl" },
            FileRole::Main,
            &cursor(),
            std::slice::from_ref(&record),
            source.reader.strip_version(),
        )
        .unwrap();
    let mut engine = Engine::new(writer, catch_registry::adapters(&host), host);
    engine.sync().unwrap();
    let reader = engine.reader();
    let listed = prompts::my_prompts(reader).unwrap().prompts;
    assert_eq!(
        listed.iter().map(|prompt| prompt.text.as_str()).collect::<Vec<_>>(),
        ["再补一个 Safari 的回归测试"]
    );
    assert_eq!(reader.search("回归测试", 10).unwrap().len(), 1);
    assert!(reader.search("白屏", 10).unwrap().is_empty());
    let session = source.parser.parse(&record).session_id.unwrap();
    let history = history::read(&adapters, reader, "claude-code", &session).unwrap();
    let kinds: Vec<_> = history.entries.iter().map(|entry| entry.kind.clone()).collect();
    assert_eq!(kinds, [ChatKind::Context, ChatKind::User]);
    drop(engine);
    data.close().unwrap();
    home.close().unwrap();
}
