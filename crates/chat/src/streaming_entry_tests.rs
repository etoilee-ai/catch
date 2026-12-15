use agent_client_protocol::v1::schema::SessionNotification;
use catch_domain::{ChatHistory, ChatKind, ChatPhase, ChatReplyStage, ChatSnapshot, HistoryIssue};
use serde_json::{Value, json};

use super::{
    read_model::ChatBaseline,
    state::{Live, State},
    tests::setup,
};

fn update(live: &Live, update: Value) {
    let mut envelope = json!({"sessionId":"session"});
    envelope["update"] = update;
    let notification: SessionNotification = serde_json::from_value(envelope).unwrap();
    let update = serde_json::to_value(notification.update).unwrap();
    live.edit(|state| state.update(&update)).unwrap();
}

fn message(live: &Live, id: &str, text: &str) {
    update(
        live,
        json!({"sessionUpdate":"agent_message_chunk", "messageId":id,
        "content":{"type":"text", "text":text}}),
    );
}

fn history() -> ChatHistory {
    ChatHistory {
        agent: "test-agent".into(),
        session_id: "session".into(),
        cwd: Some("/work".into()),
        git_branch: None,
        branches: Vec::new(),
        archived: None,
        source_available: true,
        entries: vec![super::state::entry(
            "opaque-history-id".into(),
            ChatKind::Assistant,
            "Unknown recorded stage".into(),
        )],
        notice: None,
    }
}

fn start(live: &Live) {
    live.edit(|state| {
        state.prompt("Continue").unwrap();
        state.view.phase = ChatPhase::Running;
    });
}

#[test]
fn selected_snapshot_identifies_the_actual_live_text_entry() {
    let (_, live, _, _) = setup(Some("session"));
    start(&live);
    message(&live, "native-one", "An incomplete `reference");
    let view = live.snapshot();
    let expected = view.entries.last().unwrap().id.clone();
    assert_eq!(
        serde_json::to_value(&view).unwrap().get("streaming_entry_id"),
        Some(&json!(expected)),
        "selected-runtime streaming identity must come from the reducer (docs/conversation-content.md)"
    );
}

#[test]
fn unknown_recorded_stages_never_become_live_by_attachment_or_replay() {
    let (_, live, _, _) = setup(Some("session"));
    live.edit(|state| state.seed_baseline(ChatBaseline::Recorded(history()))).unwrap();
    message(&live, "replayed", "Load replay is suppressed");
    assert_eq!(live.snapshot().entries.len(), 1);
    assert_eq!(live.snapshot().streaming_entry_id, None);
    live.edit(|state| state.view.phase = ChatPhase::Running);
    assert_eq!(live.snapshot().streaming_entry_id, None);
    live.edit(|state| {
        state.finish_loading().unwrap();
        state.view.phase = ChatPhase::Ready;
    });
    start(&live);
    assert_eq!(live.snapshot().streaming_entry_id, None);
    message(&live, "new", "Actual live text");
    let view = live.snapshot();
    assert_eq!(view.entries[0].reply_stage, None);
    assert_eq!(view.entries[0].text, "Unknown recorded stage");
    assert_eq!(view.streaming_entry_id.as_deref(), Some(view.entries.last().unwrap().id.as_str()));
}

#[test]
fn loading_replay_is_live_only_until_loading_finishes() {
    let (_, live, _, _) = setup(Some("session"));
    live.edit(|state| {
        state.seed_baseline(ChatBaseline::Replay { reason: HistoryIssue::ConversationRemoved })
    })
    .unwrap();
    message(&live, "load", "Partial replay");
    assert!(live.snapshot().streaming_entry_id.is_some());
    live.edit(State::finish_loading).unwrap();
    assert_eq!(live.snapshot().phase, ChatPhase::Connecting);
    assert_eq!(live.snapshot().streaming_entry_id, None);
    live.edit(|state| state.view.phase = ChatPhase::Ready);
    start(&live);
    message(&live, "live", "A new turn");
    assert_eq!(live.snapshot().entries.len(), 3);
    assert!(live.snapshot().streaming_entry_id.is_some());
}

#[test]
fn matching_chunks_keep_the_tail_and_native_message_or_thought_boundaries_replace_it() {
    let (_, live, _, _) = setup(Some("session"));
    start(&live);
    message(&live, "one", "First");
    let first = live.snapshot().streaming_entry_id.unwrap();
    message(&live, "one", " continued");
    assert_eq!(live.snapshot().streaming_entry_id.as_deref(), Some(first.as_str()));
    message(&live, "two", "Second");
    let second = live.snapshot().streaming_entry_id.unwrap();
    assert_ne!(first, second);
    assert_eq!(live.snapshot().entries[1].reply_stage, Some(ChatReplyStage::Interim));
    update(
        &live,
        json!({"sessionUpdate":"agent_thought_chunk",
        "content":{"type":"text", "text":"Thought"}}),
    );
    let thought = live.snapshot();
    assert_eq!(thought.entries.last().unwrap().kind, ChatKind::Thought);
    assert_ne!(thought.streaming_entry_id.as_deref(), Some(second.as_str()));
    message(&live, "three", "Third");
    let view = live.snapshot();
    assert_eq!(view.entries.last().unwrap().kind, ChatKind::Assistant);
    assert_eq!(view.streaming_entry_id.as_deref(), Some(view.entries.last().unwrap().id.as_str()));
}

#[test]
fn non_text_boundaries_clear_the_tail_without_guessing_from_words() {
    let boundaries = [
        json!({"sessionUpdate":"tool_call", "toolCallId":"new", "title":"Read",
            "kind":"read", "status":"in_progress"}),
        json!({"sessionUpdate":"plan", "entries":[{
            "content":"Work", "priority":"medium", "status":"in_progress"}]}),
        json!({"sessionUpdate":"agent_message_chunk", "content":{"type":"image",
            "mimeType":"image/png", "data":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="}}),
    ];
    for boundary in boundaries {
        let (_, live, _, _) = setup(Some("session"));
        start(&live);
        message(&live, "text", "Done, but not a confirmed final");
        assert!(live.snapshot().streaming_entry_id.is_some());
        update(&live, boundary);
        assert_eq!(live.snapshot().streaming_entry_id, None);
    }
    let (_, live, _, _) = setup(Some("session"));
    start(&live);
    message(&live, "text", "In progress");
    live.edit(|state| {
        state.reserve_steer("Follow up").unwrap();
        state.settle_steer("Follow up".into(), true);
    });
    assert_eq!(live.snapshot().entries.last().unwrap().kind, ChatKind::User);
    assert_eq!(live.snapshot().streaming_entry_id, None);
}

#[test]
fn an_older_tool_update_does_not_change_the_current_text_candidate() {
    let (_, live, _, _) = setup(Some("session"));
    start(&live);
    update(&live, json!({"sessionUpdate":"tool_call", "toolCallId":"old", "title":"Read"}));
    message(&live, "new", "Current text");
    let before = live.snapshot().streaming_entry_id;
    update(&live, json!({"sessionUpdate":"tool_call_update", "toolCallId":"old", "status":"completed"}));
    assert_eq!(live.snapshot().streaming_entry_id, before);
}

#[test]
fn phase_and_confirmed_stage_boundaries_clear_the_computed_fact() {
    let (_, live, _, _) = setup(Some("session"));
    start(&live);
    message(&live, "text", "Current text");
    let current = live.snapshot().streaming_entry_id;
    live.edit(|state| state.view.phase = ChatPhase::Cancelling);
    assert_eq!(live.snapshot().streaming_entry_id, current);
    for phase in [ChatPhase::Ready, ChatPhase::Failed, ChatPhase::Closed, ChatPhase::Occupied] {
        live.edit(|state| state.view.phase = phase);
        assert_eq!(live.snapshot().streaming_entry_id, None);
    }
    live.edit(|state| {
        state.view.phase = ChatPhase::Running;
        state.mark_interim_reply();
    });
    assert_eq!(live.snapshot().entries.last().unwrap().reply_stage, Some(ChatReplyStage::Interim));
    assert_eq!(live.snapshot().streaming_entry_id, None);
    live.edit(|state| {
        state.mark_final_reply();
    });
    assert_eq!(live.snapshot().entries.last().unwrap().reply_stage, Some(ChatReplyStage::Final));
    assert_eq!(live.snapshot().streaming_entry_id, None);
}

#[test]
fn selected_deltas_clear_metadata_explicitly_without_advancing_the_cursor() {
    let (chats, live, _, _) = setup(Some("session"));
    start(&live);
    message(&live, "text", "Current text");
    let reset = chats.changes("runtime-1", None).unwrap();
    assert!(reset.reset);
    assert_eq!(reset.snapshot.streaming_entry_id, live.snapshot().streaming_entry_id);
    assert!(reset.snapshot.streaming_entry_id.is_some());
    let unchanged = chats.changes("runtime-1", Some(reset.cursor)).unwrap();
    assert!(!unchanged.reset);
    assert!(unchanged.changes.is_empty());
    assert_eq!(unchanged.snapshot.streaming_entry_id, reset.snapshot.streaming_entry_id);
    assert!(chats.list()[0].entries.is_empty());
    assert_eq!(chats.list()[0].streaming_entry_id, None);
    live.edit(|state| state.view.phase = ChatPhase::Ready);
    let finished = chats.changes("runtime-1", Some(reset.cursor)).unwrap();
    assert_eq!(finished.cursor, reset.cursor);
    assert!(finished.changes.is_empty());
    assert_eq!(
        serde_json::to_value(&finished).unwrap()["snapshot"].get("streaming_entry_id"),
        Some(&Value::Null)
    );
    assert_eq!(live.snapshot().streaming_entry_id, None);
}

#[test]
fn old_snapshot_json_defaults_to_no_streaming_entry_without_changing_entries() {
    let (_, live, _, _) = setup(Some("session"));
    start(&live);
    message(&live, "text", "Current text");
    let mut value = serde_json::to_value(live.snapshot()).unwrap();
    value.as_object_mut().unwrap().remove("streaming_entry_id");
    let restored: ChatSnapshot = serde_json::from_value(value).unwrap();
    assert_eq!(restored.streaming_entry_id, None);
    assert_eq!(restored.entries.last().unwrap().text, "Current text");
}

#[test]
fn replayed_user_chunks_stay_literal_and_live_prompt_echoes_do_not_select_a_tail() {
    let (_, live, _, _) = setup(Some("session"));
    update(
        &live,
        json!({"sessionUpdate":"user_message_chunk",
        "content":{"type":"text", "text":"Recorded user `text"}}),
    );
    assert_eq!(live.snapshot().entries[0].kind, ChatKind::User);
    assert_eq!(live.snapshot().streaming_entry_id, None);
    live.edit(State::finish_loading).unwrap();
    start(&live);
    let before = live.snapshot().entries.len();
    update(
        &live,
        json!({"sessionUpdate":"user_message_chunk",
        "content":{"type":"text", "text":"Echo"}}),
    );
    assert_eq!(live.snapshot().entries.len(), before);
    assert_eq!(live.snapshot().streaming_entry_id, None);
}
