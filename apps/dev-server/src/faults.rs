//! Faults a browser test or a design screen asks of the agent files and of what the engine reports,
//! so the UI's failures show on the real engine (ADR-0013). `POST /control/faults` replaces them
//! all, `{}` clears them, and they hold across resets until cleared: a test sets them, then starts
//! the store over so the first sync meets them.
//!
//! - `unreadable` paths under the home lose their permissions, so the system refuses to read them
//!   as it refuses a source on the user's machine; they are restored when cleared.
//! - `isolate` texts stop an adapter's parser on any record that holds one, so the engine isolates
//!   the file as it isolates one whose parser panics, and retries it once cleared.
//! - `sync` and `watch` name a failure the engine reports instead of its writer's state, built from
//!   the engine's own types; under a failed store the archive's reads fail with its reason too. A
//!   store that cannot be opened or a watcher the system refuses do not happen safely on a
//!   developer's machine.
//! - `stall` names a step the writer reports stuck on, as a read from a drive that stopped
//!   answering leaves it, which a test cannot wait minutes for.
//! - `reindex` has the engine report parsing its archive again after a new parser version, a third
//!   of its files done: the engine shows that progress only past a batch of records, and the
//!   fixtures hold fewer.
//! - `writer` makes another process hold the store's writer, as `catch sync` does while it runs: the
//!   next start syncs the fixture, then opens Catch again on what it synced with the writer taken,
//!   so the engine waits for it. A running engine already holds the writer, so setting the fault
//!   waits for that start; clearing it lets the writer go at once and the engine syncs.

mod isolating;
mod permissions;
mod reported;
#[cfg(test)]
mod tests;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError, RwLock};

use catch_source::SourceAdapter;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::reads::Engine;
use isolating::Isolating;
use permissions::{refuse, restore};
use reported::{reindexing, store_failure, sync_stall, sync_state, watch_problem};

#[derive(Default, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Request {
    #[serde(default)]
    unreadable: Vec<PathBuf>,
    #[serde(default)]
    isolate: Vec<String>,
    sync: Option<SyncFault>,
    watch: Option<WatchFault>,
    stall: Option<StallFault>,
    reindex: Option<ReindexFault>,
    writer: Option<WriterFault>,
}

#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum SyncFault {
    /// The archive's index is missing a table, so nothing syncs until Catch is updated.
    Blocked,
    /// The disk holding Catch's data is full; a retry helps once the user frees space.
    DiskFull,
    /// The archive is damaged; its last backup can be restored.
    Damaged,
    /// The archive is damaged and its newest conversation is damaged in every backup too.
    Repair,
}

#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum WatchFault {
    /// The system gives Catch no watcher, as macOS says when it runs out of them.
    Start,
    /// One of the agents' directories cannot be watched.
    Path,
}

#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum StallFault {
    /// Reading the first agent's file has not ended for three minutes, and a change waits for it.
    Read,
}

#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum ReindexFault {
    /// The archive is parsed again, as a long history keeps it for minutes after an update.
    Running,
}

#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum WriterFault {
    /// Another process holds the store's writer.
    Held,
}

#[derive(Default)]
pub struct Faults {
    /// All but the texts to isolate, which `isolate` holds.
    request: Mutex<Request>,
    /// Read by the parsers the writer configures, so a change holds from the next record parsed.
    isolate: Arc<RwLock<Vec<String>>>,
    /// The store's writer while `writer` holds it: taken at a start, let go when cleared or reset.
    held: Mutex<Option<catch_store::Writer>>,
}

impl Faults {
    /// Replaces the faults, making the paths unreadable in `home` now; the next reset meets them too,
    /// and only it takes the writer a `writer` fault holds.
    /// `home` is `None` when the server does not own the agent home, which then takes no paths.
    /// Whether the faults changed, and whether the request was made. A request refused before it
    /// is made keeps the faults; one whose paths the system does not take leaves none, so asking
    /// again tries again.
    pub fn set(&self, mut request: Request, home: Option<&Path>) -> (bool, Result<(), String>) {
        if let Err(err) = check(&request, home) {
            return (false, Err(err));
        }
        let mut current = self.request.lock().unwrap_or_else(PoisonError::into_inner);
        let mut isolate = self.isolate.write().unwrap_or_else(PoisonError::into_inner);
        let texts = std::mem::take(&mut request.isolate);
        if *current == request && *isolate == texts {
            return (false, Ok(()));
        }
        if let Some(home) = home {
            restore(home, &current.unreadable);
            if let Err(err) = refuse(home, &request.unreadable) {
                restore(home, &request.unreadable);
                let had = *current != Request::default() || !isolate.is_empty();
                *isolate = Vec::new();
                *current = Request::default();
                self.let_go();
                return (had, Err(err));
            }
        }
        *isolate = texts;
        if request.writer.is_none() {
            self.let_go();
        }
        *current = request;
        (true, Ok(()))
    }

    /// Before a reset removes the store and the home: the writer is let go and what was made
    /// unreadable can be removed.
    pub fn release(&self, home: &Path) {
        self.let_go();
        restore(home, &self.request.lock().unwrap_or_else(PoisonError::into_inner).unreadable);
    }

    /// Whether a start opens Catch again with the store's writer held by another process.
    pub fn holds_writer(&self) -> bool {
        self.request.lock().unwrap_or_else(PoisonError::into_inner).writer.is_some()
    }

    /// Takes the writer of the store in `data_dir`, which no engine may hold, until the fault clears.
    pub fn hold(&self, data_dir: &Path) -> Result<(), catch_store::StoreError> {
        let writer = catch_store::Writer::open(data_dir)?;
        *self.held.lock().unwrap_or_else(PoisonError::into_inner) = Some(writer);
        Ok(())
    }

    /// Lets go of the store's writer, so an engine waiting for it opens the store on its next try.
    fn let_go(&self) {
        self.held.lock().unwrap_or_else(PoisonError::into_inner).take();
    }

    /// In a new home, before its first sync.
    pub fn apply(&self, home: &Path) -> Result<(), String> {
        refuse(home, &self.request.lock().unwrap_or_else(PoisonError::into_inner).unreadable)
    }

    /// The adapters with parsers that stop on the texts to isolate.
    pub fn adapters(&self, adapters: Vec<SourceAdapter>) -> Vec<SourceAdapter> {
        adapters
            .into_iter()
            .map(|adapter| SourceAdapter {
                parser: Box::new(Isolating { parser: adapter.parser, texts: Arc::clone(&self.isolate) }),
                ..adapter
            })
            .collect()
    }

    /// What the engine answers `method` with instead, if a fault says so: the failure it reports,
    /// and the store's error for every read of the archive a failed store cannot answer.
    pub fn answer(&self, engine: &Engine, method: &str) -> Option<Value> {
        let (sync, watch, stall, reindex) = {
            let request = self.request.lock().unwrap_or_else(PoisonError::into_inner);
            (request.sync, request.watch, request.stall, request.reindex)
        };
        match (method, sync) {
            ("syncState", Some(fault)) => Some(json!({ "ok": sync_state(engine, fault) })),
            ("syncState", None) => {
                reindex.and_then(|fault| reindexing(engine, fault)).map(|state| json!({ "ok": state }))
            }
            ("watchProblem", _) => watch.map(|fault| json!({ "ok": watch_problem(engine, fault) })),
            ("syncStall", _) => stall.map(|fault| json!({ "ok": sync_stall(engine, fault) })),
            (method, Some(fault)) if ARCHIVE_READS.contains(&method) => {
                let (reason, retryable) = store_failure(engine, fault);
                Some(json!({ "error": { "kind": "store", "reason": reason, "retryable": retryable } }))
            }
            _ => None,
        }
    }
}

/// Refuses paths outside the home, and any path when the server does not own the home.
fn check(request: &Request, home: Option<&Path>) -> Result<(), String> {
    if home.is_none() && !request.unreadable.is_empty() {
        return Err("unreadable paths need a fixture with an agent home".into());
    }
    for path in &request.unreadable {
        crate::fixture::destination(path).map_err(|err| err.to_string())?;
    }
    Ok(())
}

/// The reads a store that cannot be opened fails, as each reads the archive.
const ARCHIVE_READS: &[&str] = &[
    "listProjects",
    "hiddenProjects",
    "projectChanges",
    "excludedDirs",
    "listSessions",
    "placedSessions",
    "projectOverview",
    "projectPurposes",
    "listArtifacts",
    "artifactHistory",
    "artifactChanges",
    "search",
    "searchArtifacts",
    "searchConversations",
    "sessionActivity",
    "projectActivity",
    "myPrompts",
    "projectContext",
    "sessionContext",
    "todayConversations",
    "libraryToday",
    "conversationsUnder",
    "attentionList",
];
