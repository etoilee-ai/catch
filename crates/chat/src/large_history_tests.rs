use std::io::Write;

use catch_domain::{ChatFileReferenceKind, ChatFileScope, ChatKind, Cursor, FileRole, Fingerprint, HostEnv};
use catch_query::history;
use serde_json::json;

#[test]
fn large_source_browsing_resumption_and_reference_preview_share_the_baseline() {
    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path().join("project");
    std::fs::create_dir(&cwd).unwrap();
    std::fs::write(cwd.join("notes.md"), "readable notes").unwrap();
    let host = HostEnv { home: dir.path().join("home"), ..Default::default() };
    let adapters = [catch_adapter_codex::adapter(&host)];
    let path = dir.path().join("session.jsonl");
    let header = json!({"type":"session_meta", "payload":{"id":"large", "cwd":cwd}}).to_string();
    let mut file = std::fs::File::create(&path).unwrap();
    writeln!(file, "{header}").unwrap();
    let block = vec![b' '; 1024 * 1024];
    for _ in 0..65 {
        file.write_all(&block).unwrap();
        file.write_all(b"\n").unwrap();
    }
    writeln!(file, "{}", json!({"type":"response_item", "payload":{"type":"message", "role":"assistant", "content":[{"type":"output_text", "text":"See `notes.md:1`"}]}})).unwrap();
    drop(file);
    let mut writer = catch_store::Writer::open(&dir.path().join("data")).unwrap();
    let cursor = Cursor {
        offset: 0,
        size: 0,
        modified: 0,
        compressed: false,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
    };
    writer
        .append(
            catch_store::FileKey { agent: "codex", path: path.to_str().unwrap() },
            FileRole::Main,
            &cursor,
            std::slice::from_ref(&header),
            1,
        )
        .unwrap();
    let work = writer.reader().pending_index_work().unwrap().remove(0);
    writer.apply_index(&work, &[(0, adapters[0].parser.parse(&header))], 1).unwrap();
    let recorded = history::read(&adapters, writer.reader(), "codex", "large").unwrap();
    assert!(recorded.source_available);
    assert!(recorded.notice.is_none());
    let entry = recorded.entries.iter().find(|entry| entry.kind == ChatKind::Assistant).unwrap();
    let chats = crate::Chats::new(host, dir.path().into(), || {});
    let preview = chats
        .preview_reference(
            &adapters,
            writer.reader(),
            &ChatFileScope {
                agent: "codex".into(),
                session_id: "large".into(),
                runtime_id: None,
                branch_id: None,
                cwd: cwd.to_string_lossy().into(),
            },
            &entry.id,
            "notes.md:1",
            ChatFileReferenceKind::InlineCode,
        )
        .unwrap();
    assert_eq!(preview.text, "readable notes");
    let (_, live, _, _) = crate::tests::setup(Some("large"));
    live.edit(|state| {
        state.seed_baseline(crate::ChatBaseline::Recorded(recorded)).unwrap();
        assert!(state.recorded_history);
        assert!(state.view.history_notice.is_none());
        state.finish_loading().unwrap();
        state.text(ChatKind::User, "Continue").unwrap();
        assert_eq!(state.view.entries.last().unwrap().text, "Continue");
    });
    drop(chats);
    drop(writer);
    dir.close().unwrap();
}
