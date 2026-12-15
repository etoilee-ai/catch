use catch_domain::{ArchivedHistory, ChatKind, HistoryIssue, HistoryNotice};
use serde_json::json;

use super::tests::setup;

fn history(entries: Vec<catch_domain::ChatEntry>) -> catch_domain::ChatHistory {
    catch_domain::ChatHistory {
        agent: "claude-code".into(),
        session_id: "session".into(),
        cwd: Some("/work".into()),
        git_branch: None,
        branches: Vec::new(),
        archived: Some(false),
        source_available: true,
        entries,
        notice: Some(HistoryNotice::Archive { reason: ArchivedHistory::SourceMissing }),
    }
}

#[test]
fn distinct_native_messages_of_one_role_do_not_merge() {
    let (_, live, _, _) = setup(Some("session"));
    live.edit(|state| {
        for (id, text) in [("one", "Same text"), ("two", "Same text"), ("two", " continued")] {
            state
                .update(&json!({"sessionUpdate":"agent_message_chunk", "messageId":id,
                "content":{"type":"text","text":text}}))
                .unwrap();
        }
    });
    let view = live.snapshot();
    assert_eq!(view.entries.len(), 2, "native message IDs establish message boundaries");
    assert_eq!(view.entries[0].kind, ChatKind::Assistant);
    assert_eq!(view.entries[0].text, "Same text");
    assert_eq!(view.entries[1].text, "Same text continued");
}

#[test]
fn tool_metadata_keeps_the_command_apart_from_provider_title_and_output() {
    let (_, live, _, _) = setup(Some("session"));
    live.edit(|state| {
        state
            .update(&json!({"sessionUpdate":"tool_call","toolCallId":"one",
            "title":"sh -c 'cat <<EOF\n<html>large content</html>\nEOF'",
            "name":"Bash","kind":"execute","rawInput":{"command":"echo done"}}))
            .unwrap();
        state
            .update(&json!({"sessionUpdate":"tool_call_update","toolCallId":"one",
            "status":"completed","rawOutput":"done"}))
            .unwrap();
    });
    let view = live.snapshot();
    let value = serde_json::to_value(&view.entries[0]).unwrap();
    assert_eq!(value["tool"]["kind"], "execute");
    assert_eq!(value["tool"]["command"], "echo done");
    assert_eq!(value["tool"]["name"], "Bash");
    assert!(view.entries[0].title.contains("<html>"));
    assert!(view.entries[0].text.contains("done"));
}

#[test]
fn recorded_history_survives_load_replay_and_live_starts_at_a_new_message_boundary() {
    use catch_domain::{ChatPhase, ChatReplyStage};
    let (_, live, _, _) = setup(Some("session"));
    let mut recorded =
        super::state::entry("recorded-message".into(), ChatKind::Assistant, "Same text".into());
    recorded.reply_stage = Some(ChatReplyStage::Final);
    recorded.message_id = Some("native-history".into());
    recorded.at = Some(10);
    live.edit(|state| {
        state.seed_history(history(vec![recorded.clone()])).unwrap();
        state
            .update(&json!({"sessionUpdate":"agent_message_chunk","messageId":"replayed",
            "content":{"type":"text","text":"Same text"}}))
            .unwrap();
        state.update(&json!({"sessionUpdate":"tool_call","toolCallId":"old","title":"Old command"})).unwrap();
        assert_eq!(state.view.entries.len(), 1, "replay restores the agent, not a second visible history");
        assert_eq!(state.view.entries[0].id, recorded.id);
        assert_eq!(state.view.entries[0].at, Some(10));
        assert_eq!(state.view.entries[0].reply_stage, Some(ChatReplyStage::Final));
        assert!(state.view.history_notice.is_some());
        state.finish_loading().unwrap();
        state.view.phase = ChatPhase::Ready;
        state
            .update(&json!({"sessionUpdate":"agent_message_chunk",
            "content":{"type":"text","text":"Same text"}}))
            .unwrap();
        assert_eq!(state.view.entries.len(), 2, "equal text is not deduplicated or appended to history");
        assert_eq!(state.view.entries[0].text, "Same text");
        assert_eq!(state.view.entries[1].text, "Same text");
        assert_eq!(state.view.entries[0].reply_stage, Some(ChatReplyStage::Final));
    });
}

#[test]
fn an_empty_recorded_baseline_still_suppresses_replay() {
    let (_, live, _, _) = setup(Some("session"));
    live.edit(|state| {
        state.seed_baseline(super::ChatBaseline::Recorded(history(Vec::new()))).unwrap();
        state
            .update(&json!({"sessionUpdate":"user_message_chunk",
            "content":{"type":"text","text":"injected replay context"}}))
            .unwrap();
        assert!(state.view.entries.is_empty());
    });
}

#[test]
fn v2_live_text_is_streaming_while_connecting_and_never_joins_the_recorded_baseline() {
    let (_, live, _, _) = setup(Some("session"));
    live.edit(|state| {
        state.protocol_v2 = true;
        let mut past = super::state::entry("past".into(), ChatKind::Assistant, "Recorded".into());
        past.message_id = Some("past".into());
        state.seed_history(history(vec![past.clone()])).unwrap();
        assert!(state.streaming_entry_id().is_none());
        state
            .update(&json!({"sessionUpdate":"agent_message_chunk","messageId":"live",
            "content":{"type":"text","text":"HEAD-"}}))
            .unwrap();
        let streaming = state.view.entries.last().unwrap().id.clone();
        assert_eq!(state.streaming_entry_id(), Some(streaming.clone()));
        state.finish_loading().unwrap();
        state
            .update(&json!({"sessionUpdate":"agent_message_chunk","messageId":"live",
            "content":{"type":"text","text":"TAIL"}}))
            .unwrap();
        assert_eq!(
            serde_json::to_value(&state.view.entries[0]).unwrap(),
            serde_json::to_value(&past).unwrap()
        );
        assert_eq!(state.view.entries[1].text, "HEAD-TAIL");
        assert_eq!(state.streaming_entry_id(), Some(streaming));
    });
}

#[test]
fn an_unavailable_baseline_keeps_its_reason_visible_and_allows_load_replay() {
    let (chats, live, _, _) = setup(Some("session"));
    let reason = HistoryIssue::ReadLimit;
    live.edit(|state| {
        state.seed_baseline(super::ChatBaseline::Replay { reason: reason.clone() }).unwrap();
        assert!(!state.recorded_history);
        assert_eq!(state.bytes, state.view.history_notice.as_ref().unwrap().memory_bytes());
        state
            .update(&json!({"sessionUpdate":"agent_message_chunk",
            "content":{"type":"text","text":"Agent replay"}}))
            .unwrap();
        state.finish_loading().unwrap();
        state.view.phase = catch_domain::ChatPhase::Ready;
        state.prompt("Continue").unwrap();
    });
    let view = chats.snapshot("runtime-1").unwrap();
    assert_eq!(view.entries[0].text, "Agent replay");
    assert_eq!(view.entries[1].text, "Continue");
    assert!(view.error.is_none());
    let notice = view.history_notice.unwrap();
    assert_eq!(notice, HistoryNotice::Replay { reason });
    assert_eq!(chats.changes("runtime-1", Some(0)).unwrap().snapshot.history_notice, Some(notice));
}

#[test]
fn recorded_history_is_counted_against_the_runtime_memory_limit() {
    let (_, live, _, _) = setup(Some("session"));
    live.edit(|state| {
        state.bytes = crate::state::MEMORY_LIMIT - 1000;
        let result = state.seed_history(history(vec![super::state::entry(
            "history".into(),
            ChatKind::User,
            "recorded".repeat(200),
        )]));
        assert!(result.is_ok(), "a baseline that exceeds the display budget must allow agent replay");
        assert!(state.view.entries.is_empty());
        assert!(!state.recorded_history);
        assert_eq!(
            state.view.history_notice,
            Some(HistoryNotice::ReplayLimit { archived: Some(ArchivedHistory::SourceMissing) })
        );
        state
            .update(&json!({"sessionUpdate":"agent_message_chunk",
            "content":{"type":"text","text":"Replay"}}))
            .unwrap();
        assert_eq!(state.view.entries[0].text, "Replay");
    });
}

#[test]
fn only_a_new_live_item_can_confirm_an_interim_reply() {
    use catch_domain::ChatReplyStage;
    let (_, live, _, _) = setup(Some("session"));
    live.edit(|state| {
        state.view.phase = catch_domain::ChatPhase::Running;
        state
            .update(&json!({"sessionUpdate":"agent_message_chunk","messageId":"progress",
            "content":{"type":"text","text":"Checking"}}))
            .unwrap();
        assert_eq!(state.view.entries[0].reply_stage, None);
        state.update(&json!({"sessionUpdate":"tool_call","toolCallId":"one","kind":"read"})).unwrap();
        assert_eq!(state.view.entries[0].reply_stage, Some(ChatReplyStage::Interim));
        state
            .update(&json!({"sessionUpdate":"agent_message_chunk","messageId":"answer",
            "content":{"type":"text","text":"Answer"}}))
            .unwrap();
        state
            .update(&json!({"sessionUpdate":"tool_call_update","toolCallId":"one","status":"completed"}))
            .unwrap();
        assert_eq!(
            state.view.entries[2].reply_stage, None,
            "a late old tool update is not continued work after the answer"
        );
    });
}

#[test]
fn attaching_to_an_existing_connection_does_not_reload_history() {
    let (chats, live, _, _) = setup(Some("session"));
    let dir = tempfile::tempdir().unwrap();
    let writer = catch_store::Writer::open(dir.path()).unwrap();
    let view = chats
        .open_with_history(&[], writer.reader(), "claude-code", "session", || {
            panic!("an existing runtime already owns its baseline")
        })
        .unwrap();
    assert_eq!(view.runtime_id, live.snapshot().runtime_id);
    assert_eq!(chats.list().len(), 1);
    drop(writer);
}

#[test]
fn a_seeded_source_tool_keeps_its_locator_and_metadata_when_live_output_arrives() {
    let (chats, live, _, _) = setup(Some("session"));
    let mut source =
        catch_source::history::item("source/1/1/0/10/0/checksum/tool-one", ChatKind::Tool, String::new());
    source.entry.title = "Bash".into();
    source.entry.tool =
        Some(catch_source::history::tool_metadata("Bash", None, &json!({"command":"echo source"}), &[]));
    let expected = source.entry.clone();
    live.edit(|state| {
        state.seed_history(history(vec![source.entry])).unwrap();
        state.finish_loading().unwrap();
        state.view.phase = catch_domain::ChatPhase::Running;
        state
            .update(&json!({"sessionUpdate":"tool_call","toolCallId":"live",
            "name":"Bash","kind":"execute","rawOutput":"live output"}))
            .unwrap();
    });
    let view = live.snapshot();
    assert_eq!(serde_json::to_value(&view.entries[0]).unwrap(), serde_json::to_value(expected).unwrap());
    assert!(chats.detail("runtime-1", "tool-live").unwrap().contains("live output"));
}

#[test]
fn a_failed_baseline_read_returns_before_starting_the_agent() {
    use catch_domain::{Cursor, Event, FileRole, Fingerprint, HostEnv, ParsedRecord};
    use catch_store::{FileKey, StoreError, Writer};

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("session.jsonl");
    std::fs::write(&path, "{}\n").unwrap();
    let mut writer = Writer::open(&dir.path().join("data")).unwrap();
    let cursor = Cursor {
        offset: 3,
        size: 3,
        modified: 0,
        compressed: false,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
    };
    writer
        .append(
            FileKey { agent: "claude-code", path: path.to_str().unwrap() },
            FileRole::Main,
            &cursor,
            &["{}".into()],
            1,
        )
        .unwrap();
    for work in writer.reader().pending_index_work().unwrap() {
        let record = ParsedRecord {
            session_id: Some("session".into()),
            cwd: Some(dir.path().to_string_lossy().into_owned()),
            events: vec![Event::Prompt { text: "Continue".into() }],
            ..Default::default()
        };
        writer.apply_index(&work, &[(0, record)], 1).unwrap();
    }
    let chats = super::Chats::new(HostEnv::default(), dir.path().into(), || {});
    let called = std::cell::Cell::new(0);
    let error = chats
        .open_with_history(&[], writer.reader(), "claude-code", "session", || {
            called.set(called.get() + 1);
            Err(super::ChatError::Store(StoreError::RestartRequired))
        })
        .unwrap_err();
    assert!(matches!(error, super::ChatError::Store(StoreError::RestartRequired)));
    assert_eq!(called.get(), 1);
    assert!(chats.list().is_empty(), "history errors must not launch an agent");
    drop(writer);
}

#[test]
fn a_full_history_budget_leaves_the_live_connection_64_mib() {
    let (_, live, _, _) = setup(Some("session"));
    live.edit(|state| {
        let mut row = super::state::entry("history".into(), ChatKind::User, String::new());
        row.text = "x".repeat(catch_query::history::HISTORY_BUDGET - row.memory_bytes());
        let mut source = history(vec![row]);
        source.notice = None;
        state.seed_history(source).unwrap();
        assert!(state.recorded_history);
        assert!(state.view.history_notice.is_none());
        assert_eq!(state.bytes, catch_query::history::HISTORY_BUDGET);
        assert_eq!(super::state::MEMORY_LIMIT - state.bytes, 64 * 1024 * 1024);
        state.finish_loading().unwrap();
        state.text(ChatKind::User, &"next turn".repeat(4096)).unwrap();
        state.text(ChatKind::Assistant, &"answer".repeat(4096)).unwrap();
        assert_eq!(state.view.entries.len(), 3);
    });
}
