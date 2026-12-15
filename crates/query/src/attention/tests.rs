use catch_domain::{
    ChatFailure, ChatIssue, ChatRequest, Cursor, Event, FileRole, Fingerprint, ParsedRecord,
    ProjectAssignment,
};
use catch_store::{FileKey, Writer};

use super::*;

const AGENT: &str = "test";
const NOW: Millis = 30 * 24 * 60 * 60 * 1000;

fn started(writer: &mut Writer, session_id: &str, at: Millis) {
    writer.start_chat_run(AGENT, session_id, at).unwrap();
}

fn ended(writer: &mut Writer, session_id: &str, at: Millis, end: &ChatRunEnd) {
    writer.end_chat_run(AGENT, session_id, at, end).unwrap();
}

fn add_session(writer: &mut Writer, id: &str, project: &str) {
    let key = FileKey { agent: AGENT, path: &format!("/{id}.jsonl") };
    let cursor = Cursor {
        offset: 1,
        size: 1,
        modified: 0,
        compressed: false,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
    };
    writer.append(key, FileRole::Main, &cursor, &["{}".into()], 1).unwrap();
    let pending = writer.reader().pending_index_work().unwrap();
    let [work] = pending.as_slice() else { panic!("expected one newly archived conversation") };
    let record = ParsedRecord {
        session_id: Some(id.into()),
        cwd: Some(project.into()),
        at: Some(1),
        events: vec![Event::Prompt { text: format!("prompt of {id}") }],
        ..Default::default()
    };
    writer.apply_index(work, &[(0, record)], 1).unwrap();
    writer
        .set_projects(&[(AGENT.into(), id.into(), ProjectAssignment::Project { root: project.into() })])
        .unwrap();
}

fn view(session_id: &str, phase: ChatPhase, requests: Vec<ChatRequest>) -> ChatSnapshot {
    ChatSnapshot {
        runtime_id: format!("runtime-{session_id}"),
        agent: AGENT.into(),
        session_id: Some(session_id.into()),
        cwd: "/work".into(),
        phase,
        turn: 1,
        can_steer: false,
        streaming_entry_id: None,
        entries: Vec::new(),
        history_notice: None,
        requests,
        error: None,
        auth_required: false,
        stop_reason: None,
    }
}

fn permission(title: &str) -> ChatRequest {
    ChatRequest {
        id: "r-1".into(),
        kind: "permission".into(),
        title: title.into(),
        choices: Vec::new(),
        schema: None,
    }
}

fn states(writer: &Writer, live: &[ChatSnapshot], now: Millis) -> Vec<(String, AttentionState)> {
    attention_at(writer.reader(), live, &[], now)
        .unwrap()
        .into_iter()
        .map(|item| (item.session_id, item.state))
        .collect()
}

#[test]
fn conversations_catch_did_not_run_never_need_the_user() {
    let data = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(data.path()).unwrap();
    add_session(&mut writer, "terminal", "/work/app");
    // Opening a conversation connects to it without running a turn.
    let open = [view("terminal", ChatPhase::Ready, Vec::new())];
    assert!(states(&writer, &open, NOW).is_empty());
    writer.view_chat(AGENT, "terminal", NOW).unwrap();
    assert!(writer.reader().chat_runs().unwrap().is_empty());
}

#[test]
fn a_turn_that_ended_needs_the_user_until_they_view_it_and_one_they_stopped_never_does() {
    let data = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(data.path()).unwrap();
    let interrupted = ChatFailure::ChatIssue { reason: ChatIssue::ConnectionClosed };
    for (id, end) in [
        ("done", ChatRunEnd::Completed),
        ("failed", ChatRunEnd::Failed { reason: Some(ChatIssue::MaxTokens) }),
        ("lost", ChatRunEnd::Lost { reason: interrupted.clone() }),
        ("stopped", ChatRunEnd::Stopped),
    ] {
        started(&mut writer, id, NOW - 100);
        ended(&mut writer, id, NOW - 50, &end);
    }
    started(&mut writer, "quit", NOW - 100);
    writer.end_quit_chat_runs(NOW - 40, &Default::default()).unwrap();

    assert_eq!(
        states(&writer, &[], NOW),
        [
            ("failed".to_owned(), AttentionState::Failed { reason: Some(ChatIssue::MaxTokens) }),
            ("quit".to_owned(), AttentionState::Interrupted { reason: None }),
            ("lost".to_owned(), AttentionState::Interrupted { reason: Some(interrupted) }),
            ("done".to_owned(), AttentionState::Finished),
        ]
    );
    writer.view_chat(AGENT, "done", NOW).unwrap();
    writer.view_chat(AGENT, "quit", NOW).unwrap();
    let left: Vec<_> = states(&writer, &[], i64::MAX / 2).into_iter().map(|(id, _)| id).collect();
    assert!(left.is_empty(), "seven days later nothing is left: {left:?}");
    let left: Vec<_> = states(&writer, &[], NOW).into_iter().map(|(id, _)| id).collect();
    assert_eq!(left, ["failed", "lost"]);
}

#[test]
fn a_conversation_with_no_turn_for_seven_days_leaves_by_itself() {
    let data = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(data.path()).unwrap();
    started(&mut writer, "old", 0);
    ended(&mut writer, "old", 10, &ChatRunEnd::Completed);
    assert_eq!(states(&writer, &[], 10 + SETTLE_AFTER).len(), 1);
    assert!(states(&writer, &[], 11 + SETTLE_AFTER).is_empty());
}

#[test]
fn ignoring_holds_until_catch_runs_another_turn() {
    let data = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(data.path()).unwrap();
    started(&mut writer, "s", 1);
    ended(&mut writer, "s", 2, &ChatRunEnd::Failed { reason: Some(ChatIssue::MaxTokens) });
    writer.ignore_chat(AGENT, "s", NOW).unwrap();
    assert!(states(&writer, &[], NOW).is_empty());

    started(&mut writer, "s", NOW + 1);
    let running = [view("s", ChatPhase::Running, Vec::new())];
    assert_eq!(states(&writer, &running, NOW), [("s".to_owned(), AttentionState::Running)]);
    ended(&mut writer, "s", NOW + 2, &ChatRunEnd::Completed);
    let idle = [view("s", ChatPhase::Ready, Vec::new())];
    assert_eq!(states(&writer, &idle, NOW), [("s".to_owned(), AttentionState::Finished)]);
}

#[test]
fn a_turn_whose_write_waits_behind_a_sync_shows_as_catch_saw_it() {
    let data = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(data.path()).unwrap();
    started(&mut writer, "s", 1);
    ended(&mut writer, "s", 2, &ChatRunEnd::Completed);
    writer.ignore_chat(AGENT, "s", NOW).unwrap();
    let later = NOW + 10;
    let seen = |session_id: &str, end: Option<ChatRunEnd>| ChatRun {
        agent: AGENT.into(),
        session_id: session_id.into(),
        started_at: later,
        ended_at: end.as_ref().map(|_| later + 5),
        end,
        viewed_at: None,
        ignored_at: None,
    };
    let listed = |live: &[ChatSnapshot], seen: &[ChatRun]| -> Vec<(String, AttentionState)> {
        let items = attention_at(writer.reader(), live, seen, later + 6).unwrap();
        items.into_iter().map(|item| (item.session_id, item.state)).collect()
    };
    // A new turn in the ignored conversation shows while its start is still unwritten.
    let running = [view("s", ChatPhase::Running, Vec::new())];
    assert_eq!(listed(&running, &[seen("s", None)]), [("s".to_owned(), AttentionState::Running)]);
    // Once it ended, it shows as it ended, as does a conversation with nothing stored yet.
    let idle = [view("s", ChatPhase::Ready, Vec::new())];
    let failed = ChatRunEnd::Failed { reason: Some(ChatIssue::MaxTokens) };
    assert_eq!(
        listed(&idle, &[seen("s", Some(failed)), seen("new", Some(ChatRunEnd::Completed))]),
        [
            ("s".to_owned(), AttentionState::Failed { reason: Some(ChatIssue::MaxTokens) }),
            ("new".to_owned(), AttentionState::Finished),
        ]
    );
}

#[test]
fn what_a_connection_shows_now_comes_first_and_shows_once() {
    let data = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(data.path()).unwrap();
    started(&mut writer, "asks", NOW - 10);
    writer.ignore_chat(AGENT, "asks", NOW).unwrap();
    started(&mut writer, "works", NOW - 5);
    ended(&mut writer, "works", NOW - 6, &ChatRunEnd::Completed);
    started(&mut writer, "ending", NOW - 3);
    let live = [
        view("works", ChatPhase::Running, Vec::new()),
        view("asks", ChatPhase::Running, vec![permission("Run npm test")]),
        view("ending", ChatPhase::Ready, Vec::new()),
    ];
    assert_eq!(
        states(&writer, &live, NOW),
        [
            (
                "asks".to_owned(),
                AttentionState::Waiting { request: "permission".into(), title: "Run npm test".into() }
            ),
            ("works".to_owned(), AttentionState::Running),
        ],
        "a waiting agent shows even when ignored; one conversation shows once"
    );
}

#[test]
fn a_hidden_project_shows_only_an_agent_waiting_for_the_user() {
    let data = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(data.path()).unwrap();
    let project = "/work/app";
    add_session(&mut writer, "done", project);
    add_session(&mut writer, "asks", project);
    writer.edit_project(project, &catch_domain::ProjectEdit { hidden: true, ..Default::default() }).unwrap();
    started(&mut writer, "done", NOW - 10);
    ended(&mut writer, "done", NOW - 5, &ChatRunEnd::Completed);
    let live = [view("asks", ChatPhase::Running, vec![permission("Edit app.ts")])];
    let items = attention_at(writer.reader(), &live, &[], NOW).unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].session.as_ref().unwrap().first_prompt.as_deref(), Some("prompt of asks"));
}
