//! Projects the conversations Catch ran that need the user, from recorded turns and live state.

use std::collections::{HashMap, HashSet};

use catch_domain::{AttentionItem, AttentionState, ChatPhase, ChatRun, ChatRunEnd, ChatSnapshot, Millis};
use catch_store::Reader;

/// A conversation with no turn Catch saw for this long leaves 要处理 by itself.
const SETTLE_AFTER: Millis = 7 * 24 * 60 * 60 * 1000;

/// The conversations that need the user, most urgent first: waiting for the user, failed,
/// interrupted, finished, running; the newest first within each. `live` is every open connection
/// and `seen` the turns this launch saw (`Chats::seen_runs`, read after `live`).
pub fn attention_at(
    reader: &Reader,
    live: &[ChatSnapshot],
    seen: &[ChatRun],
    now: Millis,
) -> catch_store::Result<Vec<AttentionItem>> {
    let mut recorded = reader.chat_runs()?;
    // A turn this launch saw is ahead of its write, which may wait behind a sync: its start and end
    // replace the stored ones, and what the user did stays as stored.
    for run in seen {
        match recorded.iter_mut().find(|stored| key(stored) == key(run)) {
            Some(stored) => {
                stored.started_at = run.started_at;
                stored.ended_at = run.ended_at;
                stored.end.clone_from(&run.end);
            }
            None => recorded.push(run.clone()),
        }
    }
    let runs: HashMap<(&str, &str), &ChatRun> = recorded.iter().map(|run| (key(run), run)).collect();
    let mut items = Vec::new();
    // An open connection shows what is happening now; an idle one adds nothing to its record.
    for view in live {
        let Some(session_id) = view.session_id.as_deref() else { continue };
        if !matches!(view.phase, ChatPhase::Running | ChatPhase::Cancelling | ChatPhase::Ready) {
            continue;
        }
        let run = runs.get(&(view.agent.as_str(), session_id));
        let state = if let Some(request) = view.requests.first() {
            AttentionState::Waiting { request: request.kind.clone(), title: request.title.clone() }
        } else if view.phase != ChatPhase::Ready && !run.is_some_and(|run| ignored(run)) {
            AttentionState::Running
        } else {
            continue;
        };
        let at = run.map_or(now, |run| run.started_at);
        items.push(item(&view.agent, session_id, state, at, Some(view.runtime_id.clone())));
    }
    for run in &recorded {
        let listed = items.iter().any(|item| (item.agent.as_str(), item.session_id.as_str()) == key(run));
        // A turn still running, or whose end is still being written, is judged once it ended.
        let (Some(ended_at), Some(end)) = (run.ended_at, &run.end) else { continue };
        if listed {
            continue;
        }
        let state = match end {
            ChatRunEnd::Completed => AttentionState::Finished,
            ChatRunEnd::Failed { reason } => AttentionState::Failed { reason: reason.clone() },
            ChatRunEnd::Lost { reason } => AttentionState::Interrupted { reason: Some(reason.clone()) },
            ChatRunEnd::Quit => AttentionState::Interrupted { reason: None },
            ChatRunEnd::Stopped => continue,
        };
        let seen = run.viewed_at.is_some_and(|viewed| viewed >= ended_at);
        if seen || ignored(run) || ended_at < now - SETTLE_AFTER {
            continue;
        }
        items.push(item(&run.agent, &run.session_id, state, ended_at, None));
    }
    let hidden: HashSet<String> = reader.hidden_projects()?.into_iter().map(|project| project.id).collect();
    for item in &mut items {
        item.session = reader.session(&item.agent, &item.session_id)?;
    }
    // A conversation in a hidden project stays out unless its agent is blocked on the user.
    items.retain(|item| {
        matches!(item.state, AttentionState::Waiting { .. })
            || item.session.as_ref().is_none_or(|session| !hidden.contains(&session.project_id))
    });
    items.sort_by_key(|item| (rank(&item.state), std::cmp::Reverse(item.at)));
    Ok(items)
}

fn key(run: &ChatRun) -> (&str, &str) {
    (run.agent.as_str(), run.session_id.as_str())
}

/// Ignoring holds until Catch starts another turn in the conversation.
fn ignored(run: &ChatRun) -> bool {
    run.ignored_at.is_some_and(|ignored| ignored >= run.started_at)
}

fn item(
    agent: &str,
    session_id: &str,
    state: AttentionState,
    at: Millis,
    runtime_id: Option<String>,
) -> AttentionItem {
    AttentionItem { agent: agent.into(), session_id: session_id.into(), state, at, runtime_id, session: None }
}

fn rank(state: &AttentionState) -> u8 {
    match state {
        AttentionState::Waiting { .. } => 0,
        AttentionState::Failed { .. } => 1,
        AttentionState::Interrupted { .. } => 2,
        AttentionState::Finished => 3,
        AttentionState::Running => 4,
    }
}

#[cfg(test)]
mod tests;
