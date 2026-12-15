//! Archived question replies must repair their text, search and common-prompt decisions together.

use std::path::Path;

use catch_domain::{Cursor, Event, FileRole, Fingerprint, HostEnv};
use catch_engine::{Engine, prompts};
use catch_source::SourceAdapter;
use catch_store::{FileKey, PromptChoice, Writer};

#[test]
fn replaying_archived_question_replies_preserves_marked_and_removed_choices_without_the_source() {
    for choice in [PromptChoice::Marked, PromptChoice::Removed] {
        let home = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        let (source, records, original) = question_replies(home.path());
        let path = home.path().join(".codex/sessions/2026/11/24/rollout-gone.jsonl");
        assert!(!path.exists());
        let mut writer = Writer::open(data.path()).unwrap();
        writer
            .append(
                FileKey { agent: "codex", path: &path.to_string_lossy() },
                FileRole::Main,
                &Cursor {
                    offset: 1,
                    fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
                    size: 1,
                    modified: 0,
                    compressed: false,
                },
                &records,
                source.reader.strip_version(),
            )
            .unwrap();
        let mut work = writer.reader().pending_index_work().unwrap().remove(0);
        let mut legacy: Vec<_> = records
            .iter()
            .enumerate()
            .map(|(seq, record)| (seq as u64, source.parser.parse(record)))
            .collect();
        let session = legacy[0].1.session_id.clone().unwrap();
        for (_, record) in &mut legacy[1..] {
            record.events = vec![Event::Prompt { text: original.clone() }];
            record.previous_prompt = None;
        }
        // A migration marks indexed versions stale. Seed the previous parser's rows in that state.
        work.version = -1;
        writer.apply_index(&work, &legacy, records.len() as u64).unwrap();
        let old_sentence = prompts::my_prompts(writer.reader()).unwrap().prompts[0].sentence.clone();
        writer.set_prompt_choice(&[old_sentence], choice).unwrap();

        let host = HostEnv { home: home.path().to_owned(), vars: Default::default() };
        let mut engine = Engine::new(writer, catch_registry::adapters(&host), host.clone());
        let report = engine.sync().unwrap();
        assert_eq!(report.files_read, 0);
        assert!(report.failures.is_empty());
        let listed = prompts::my_prompts(engine.reader()).unwrap();
        assert_eq!(listed.prompts.len(), 3);
        assert!(listed.prompts.iter().all(|prompt| {
            prompt.text == "我会手动处理" && prompt.common == (choice == PromptChoice::Marked)
        }));
        let sentence = &listed.prompts[0].sentence;
        assert_eq!(engine.reader().prompt_choices().unwrap()[sentence].choice, choice);
        assert!(engine.reader().search("questionItemId", 10).unwrap().is_empty());
        assert!(!engine.reader().search("我会手动处理", 10).unwrap().is_empty());
        let session = engine.reader().session("codex", &session).unwrap().unwrap();
        assert_eq!(session.first_prompt.as_deref(), Some("我会手动处理"));
        assert_eq!(session.turn_count, 3);
        assert_eq!(
            engine
                .reader()
                .records(work.file_id, 1, 0)
                .unwrap()
                .into_iter()
                .map(|(_, line)| line)
                .collect::<Vec<_>>(),
            records
        );
        drop(engine);

        let mut engine =
            Engine::new(Writer::open(data.path()).unwrap(), catch_registry::adapters(&host), host);
        engine.sync().unwrap();
        assert_eq!(prompts::my_prompts(engine.reader()).unwrap(), listed);
        drop(engine);
        data.close().unwrap();
        home.close().unwrap();
    }
}

/// The Codex fixture's session start and one question reply repeated three times, with the reply's
/// text as the previous parser stored it.
fn question_replies(home: &Path) -> (SourceAdapter, Vec<String>, String) {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/codex/0.171.0-alpha.13");
    let fixture_host = HostEnv {
        home: home.to_owned(),
        vars: [("CODEX_HOME".into(), fixture.as_os_str().to_owned())].into(),
    };
    let source = catch_registry::adapters(&fixture_host)
        .into_iter()
        .find(|source| source.id.as_str() == "codex")
        .expect("the registry includes Codex");
    let file = source
        .reader
        .discover()
        .files
        .into_iter()
        .find(|file| file.path.to_string_lossy().ends_with("000000000003.jsonl"))
        .expect("the fixture has the question-reply session");
    let batch = source.reader.read(&file, None).expect("the fixture reads").expect("the fixture has records");
    let parsed = source.parser.parse(&batch.records[1]);
    let original = parsed.previous_prompt.unwrap_or_else(|| match &parsed.events[0] {
        Event::Prompt { text } => text.clone(),
        _ => panic!("a question reply is a user prompt"),
    });
    assert!(original.starts_with("<send_user_message_question_reply>"));
    let reply = &batch.records[1];
    let records = vec![batch.records[0].clone(), reply.clone(), reply.clone(), reply.clone()];
    (source, records, original)
}
