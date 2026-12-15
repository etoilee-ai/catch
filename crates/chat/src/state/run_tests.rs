use std::sync::{Arc, Mutex};

use catch_domain::{ChatIssue, ChatPhase, ChatRunEnd, ChatRunEvent, ChatSnapshot};

use super::{ChatError, Live, State};

#[test]
fn a_late_protocol_failure_cannot_reopen_a_closed_conversation() {
    let (chats, live, _, _) = crate::tests::setup(None);
    chats.close("runtime-1").unwrap();
    let installed = live.end_with_error(ChatPhase::Failed, ChatIssue::ConnectionClosed.into());
    assert!(installed.is_none(), "close owns the final state (ADR-0006)");
    let view = live.summary();
    assert_eq!(view.phase, ChatPhase::Closed);
    assert!(view.error.is_none());
}

#[test]
fn a_process_owner_failure_remains_visible_after_close() {
    let (chats, live, _, _) = crate::tests::setup(None);
    chats.close("runtime-1").unwrap();
    let installed = live.end_with_process_error(catch_domain::shutdown::ShutdownError::Unconfirmed.into());
    assert!(installed.is_some(), "unconfirmed process exit remains visible (ADR-0006)");
    assert_eq!(live.summary().phase, ChatPhase::Failed);
}

fn live() -> (Live, Arc<Mutex<Vec<ChatRunEvent>>>) {
    let events = Arc::new(Mutex::new(Vec::new()));
    let seen = events.clone();
    let view = ChatSnapshot {
        runtime_id: "r".into(),
        agent: "codex".into(),
        session_id: Some("s".into()),
        cwd: "/work".into(),
        phase: ChatPhase::Ready,
        turn: 0,
        can_steer: false,
        streaming_entry_id: None,
        entries: Vec::new(),
        history_notice: None,
        requests: Vec::new(),
        error: None,
        auth_required: false,
        stop_reason: None,
    };
    let runs = Arc::new(move |event| seen.lock().unwrap().push(event));
    let live = Live {
        inputs: std::sync::Arc::new(|_| {}),
        state: Mutex::new(State::new(view)),
        changed: Arc::new(|| {}),
        runs,
        ended: Default::default(),
    };
    (live, events)
}

/// Runs one turn that ends with `end` and returns how Catch recorded its end, if at all.
fn turn(end: impl FnOnce(&Live)) -> Option<ChatRunEnd> {
    let (live, events) = live();
    live.edit(|s| s.view.phase = ChatPhase::Running);
    end(&live);
    let events = events.lock().unwrap();
    assert!(matches!(&events[0], ChatRunEvent::Started { session_id, .. } if session_id == "s"));
    events.get(1).map(|event| match event {
        ChatRunEvent::Ended { end, .. } => end.clone(),
        ChatRunEvent::Started { .. } => panic!("a second start"),
    })
}

#[test]
fn each_turn_end_is_recorded_as_catch_saw_it() {
    let finished = turn(|live| {
        live.edit(|s| {
            s.run_end = Some(ChatRunEnd::Completed);
            s.view.phase = ChatPhase::Ready;
        });
    });
    assert_eq!(finished, Some(ChatRunEnd::Completed));

    let failed = turn(|live| {
        live.edit(|s| s.run_end = Some(ChatRunEnd::Failed { reason: Some(ChatIssue::MaxTokens) }));
        live.fail(ChatError::Message("Agent ended the request".into()));
    });
    assert_eq!(failed, Some(ChatRunEnd::Failed { reason: Some(ChatIssue::MaxTokens) }));

    let lost = turn(|live| live.fail(ChatError::Message("Agent connection closed".into())));
    assert_eq!(
        lost,
        Some(ChatRunEnd::Lost {
            reason: catch_domain::ChatFailure::Diagnostic { message: "Agent connection closed".into() },
        })
    );
}

#[test]
fn a_turn_ended_by_another_thread_at_once_still_ends_after_it_started() {
    let events = Arc::new(Mutex::new(Vec::new()));
    let (started, wait) = std::sync::mpsc::channel();
    let seen = events.clone();
    let runs = Arc::new(move |event: ChatRunEvent| {
        if matches!(event, ChatRunEvent::Started { .. }) {
            started.send(()).unwrap();
            // Long enough for the other thread to end the turn if nothing held it back.
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        seen.lock().unwrap().push(event);
    });
    let (live, _) = live();
    let live = Arc::new(Live { runs, ..live });
    let ending = live.clone();
    let other = std::thread::spawn(move || {
        wait.recv().unwrap();
        ending.fail(ChatError::Message("Agent connection closed".into()));
    });
    live.edit(|s| s.view.phase = ChatPhase::Running);
    other.join().unwrap();
    let events = events.lock().unwrap();
    assert!(matches!(events[..], [ChatRunEvent::Started { .. }, ChatRunEvent::Ended { .. }]));
}

#[test]
fn a_turn_the_user_stopped_or_closed_is_stopped_and_one_cut_by_quitting_is_left_open() {
    let cancelled = turn(|live| {
        live.edit(|s| {
            s.stopping = true;
            s.view.phase = ChatPhase::Cancelling;
        });
        // The agent may still report a normal end after the user asked it to stop.
        live.edit(|s| {
            s.run_end = Some(ChatRunEnd::Completed);
            s.view.phase = ChatPhase::Ready;
        });
    });
    assert_eq!(cancelled, Some(ChatRunEnd::Stopped));

    let closed = turn(|live| {
        live.edit(|s| {
            s.stopping = true;
            s.view.phase = ChatPhase::Closed;
        });
    });
    assert_eq!(closed, Some(ChatRunEnd::Stopped));

    // Quitting closes every connection; the next launch records these turns as interrupted.
    assert_eq!(turn(|live| live.edit(|s| s.view.phase = ChatPhase::Closed)), None);
}
