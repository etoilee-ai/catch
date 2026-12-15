//! What the engine reports instead of its writer's state under a named fault, built from the
//! engine's own types.

use catch_domain::{
    DroppedConversation, StoreFailure, StoreRecovery, SyncFailure, SyncStage, SyncStall, SyncState,
    SystemText, WatchProblem,
};

use super::{ReindexFault, StallFault, SyncFault, WatchFault};
use crate::reads::Engine;

/// Why the store fails under `fault`, and whether trying again may help.
pub(super) fn store_failure(engine: &Engine, fault: SyncFault) -> (StoreFailure, bool) {
    match fault {
        SyncFault::Blocked => (
            StoreFailure::System { detail: SystemText::verbatim("no such table: idx.prompt_choice_alias") },
            true,
        ),
        SyncFault::DiskFull => (
            StoreFailure::DiskFull {
                detail: SystemText::verbatim("Error code 13: database or disk is full"),
            },
            true,
        ),
        SyncFault::Damaged | SyncFault::Repair => {
            let path = engine.data_dir.join("archive.db").to_string_lossy().into_owned();
            (StoreFailure::Damaged { path }, false)
        }
    }
}

pub(super) fn sync_state(engine: &Engine, fault: SyncFault) -> SyncState {
    let (reason, retryable) = store_failure(engine, fault);
    let failure = SyncFailure::Store { reason };
    match fault {
        SyncFault::Blocked | SyncFault::DiskFull => SyncState::failed(failure, retryable),
        SyncFault::Damaged => {
            let at = match engine.writer.state() {
                SyncState::Synced { at } | SyncState::SyncedWithErrors { at, .. } => Some(at),
                _ => None,
            };
            let recovery = StoreRecovery { restore_at: at, dropped: Vec::new() };
            SyncState::Failed { reason: failure, retryable, recovery: Some(recovery) }
        }
        SyncFault::Repair => {
            let dropped = newest_conversation(engine).into_iter().collect();
            let recovery = StoreRecovery { restore_at: None, dropped };
            SyncState::Failed { reason: failure, retryable, recovery: Some(recovery) }
        }
    }
}

/// The newest conversation and its agent file, as a recovery that drops it names them.
fn newest_conversation(engine: &Engine) -> Option<DroppedConversation> {
    let session =
        engine.reads.request().list_sessions(None, None, false, 1).ok()?.sessions.into_iter().next()?;
    let reader = catch_store::Reader::open(&engine.data_dir).ok()?;
    let file = reader.session_files(session.agent.as_str(), &session.session_id).ok()?.into_iter().next()?;
    Some(DroppedConversation {
        agent: session.agent.as_str().to_owned(),
        title: session.first_prompt,
        path: file.path,
    })
}

pub(super) fn sync_stall(engine: &Engine, fault: StallFault) -> SyncStall {
    match fault {
        StallFault::Read => SyncStall {
            stage: SyncStage::Read,
            agent: engine.agents.first().map(|agent| agent.id.as_str().to_owned()),
            minutes: 3,
            edits_waiting: true,
        },
    }
}

/// A third of the files the archive holds parsed again, as the engine counts them.
pub(super) fn reindexing(engine: &Engine, fault: ReindexFault) -> Option<SyncState> {
    match fault {
        ReindexFault::Running => {
            let counts = catch_store::Reader::open(&engine.data_dir).ok()?.source_counts().ok()?;
            let total: u32 = counts.iter().map(|counted| counted.files).sum();
            Some(SyncState::Reindexing { done: total / 3, total })
        }
    }
}

pub(super) fn watch_problem(engine: &Engine, fault: WatchFault) -> WatchProblem {
    let detail = SystemText::verbatim("too many open files (os error 24)");
    match fault {
        WatchFault::Start => WatchProblem::Start { detail },
        WatchFault::Path => {
            let path = engine.host.home.join(".codex/sessions").to_string_lossy().into_owned();
            WatchProblem::Path { path, detail }
        }
    }
}
