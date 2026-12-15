//! Native chat (ADR-0006): user-initiated ACP conversations, each on its own thread with a Tokio
//! runtime, and the actions on files they observed. No archive writes and no credentials are read
//! here. The rest of the core stays synchronous; apps compose the two.

mod call_error;
pub use call_error::{ChatCallError, ChatError};

mod changes;
mod cli_install;
#[cfg(test)]
mod cli_install_tests;
mod cli_maintenance;
#[cfg(test)]
mod cli_maintenance_tests;
mod cli_releases;
mod cli_update;
#[cfg(test)]
mod cli_update_tests;

#[cfg(test)]
mod cli_update_claude_process_tests;
#[cfg(test)]
mod cli_update_standalone_process_tests;
mod connection;
mod file_reference;
mod files;
mod handoff;
mod input;
mod input_actions;
#[cfg(test)]
mod large_history_tests;
mod launch;
#[cfg(test)]
mod launch_env_tests;
mod lifecycle;
mod process;
mod process_diagnostics;
mod read_model;
#[cfg(test)]
mod read_model_tests;
mod requests;
mod runtime;
mod runtime_options;
mod runtime_v2;
mod startup;
#[cfg(test)]
mod startup_tests;
mod state;
#[cfg(test)]
mod streaming_entry_tests;
mod terminal;
#[cfg(test)]
mod terminal_tests;
#[cfg(test)]
mod test_support;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod tool_budget_tests;
mod tool_detail;
mod tools;
mod turns;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicU64;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, RwLock};

use catch_domain::{
    ChatCapability, ChatFailure, ChatPhase, ChatRun, ChatRunEvent, ChatSnapshot, ChatSteerOutcome,
    ContextText, HostEnv,
};
use catch_source::SourceAdapter;
use catch_source::acp::AcpLaunch;
use serde_json::Value;
use tokio::sync::{mpsc, oneshot};

use read_model::ChatBaseline;
use state::{Live, State};
use turns::SeenRuns;

/// Locks a map that a panic cannot leave half-changed: each change to it is one insertion or removal,
/// so later calls go on with it. The panic hook has already put the panic in the runtime log.
fn recover<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(|poisoned| {
        lock.clear_poison();
        tracing::warn!("continuing with native chat data a panicking thread held");
        poisoned.into_inner()
    })
}

fn check_working_directory(cwd: &str) -> Result<(), ChatError> {
    if !Path::new(cwd).is_dir() {
        return Err(ChatError::MissingDirectory(cwd.into()));
    }
    Ok(())
}

impl From<ChatError> for ChatFailure {
    fn from(error: ChatError) -> Self {
        match error {
            ChatError::Issue(reason) => Self::ChatIssue { reason },
            error => Self::Diagnostic { message: catch_redact::redact(&error.to_string()).text },
        }
    }
}

impl From<ChatError> for ChatSteerOutcome {
    fn from(error: ChatError) -> Self {
        match error {
            ChatError::Shutdown(reason) => Self::Shutdown { reason },
            error => Self::Rejected { failure: error.into() },
        }
    }
}

pub(crate) enum Control {
    Prompt(input::Submission),
    Steer { turn: u32, submission: input::Submission, reply: oneshot::Sender<ChatSteerOutcome> },
    Cancel,
    Close,
}

struct CliProcess {
    agent: String,
    runtime_id: String,
    completion: catch_domain::shutdown::Completion,
}

struct Slot {
    live: Arc<Live>,
    control: mpsc::UnboundedSender<Control>,
}

const MAX_CONNECTIONS: usize = 8;

fn inactive(phase: &ChatPhase) -> bool {
    matches!(phase, ChatPhase::Closed | ChatPhase::Failed | ChatPhase::Occupied)
}

fn check_slots(
    slots: &HashMap<String, Slot>,
    agent: &str,
    session_id: Option<&str>,
) -> Result<Option<ChatSnapshot>, ChatError> {
    if let Some(id) = session_id
        && let Some(slot) = slots.values().find(|slot| {
            let view = slot.live.summary();
            view.agent == agent && view.session_id.as_deref() == Some(id) && !inactive(&view.phase)
        })
    {
        return Ok(Some(slot.live.snapshot()));
    }
    if slots.len() >= MAX_CONNECTIONS && slots.values().all(|slot| !inactive(&slot.live.identity().0)) {
        return Err(ChatError::Issue(catch_domain::ChatIssue::TooManyConnections));
    }
    Ok(None)
}

fn reclaim_inactive_slot(slots: &mut HashMap<String, Slot>) {
    if slots.len() < MAX_CONNECTIONS {
        return;
    }
    let oldest = slots
        .iter()
        .filter(|(_, slot)| inactive(&slot.live.identity().0))
        .min_by_key(|(id, _)| id.parse::<u64>().unwrap_or(u64::MAX))
        .map(|(id, _)| id.clone());
    if let Some(slot) = oldest.and_then(|id| slots.remove(&id)) {
        let _ = slot.control.send(Control::Close);
    }
}

/// Owns processes independently of pages and of the synchronous archive writer.
pub struct Chats {
    history_cache: Arc<catch_query::history::HistoryCache>,
    cli_maintenance: RwLock<()>,
    cli_install: Mutex<Option<cli_install::Operation>>,
    cli_processes: Mutex<Vec<CliProcess>>,
    slots: Mutex<HashMap<String, Slot>>,
    prepared: Mutex<HashMap<String, catch_domain::ChatHandoff>>,
    sequence: AtomicU64,
    cli_context: Mutex<cli_maintenance::Context>,
    resources: PathBuf,
    changed: Arc<dyn Fn() + Send + Sync>,
    runs: Arc<dyn Fn(ChatRunEvent) -> bool + Send + Sync>,
    seen: Arc<SeenRuns>,
    inputs: Arc<dyn Fn(catch_domain::InputReceipt) + Send + Sync>,
    shutdown: Arc<catch_domain::shutdown::Shutdown>,
    stopping: tokio::sync::watch::Sender<bool>,
}

impl Chats {
    pub fn new(host: HostEnv, resources: PathBuf, changed: impl Fn() + Send + Sync + 'static) -> Self {
        Self {
            history_cache: Arc::default(),
            cli_maintenance: RwLock::default(),
            cli_install: Mutex::default(),
            cli_processes: Mutex::default(),
            slots: Mutex::default(),
            prepared: Mutex::default(),
            sequence: AtomicU64::new(1),
            cli_context: Mutex::new(cli_maintenance::Context::new(host)),
            resources,
            changed: Arc::new(changed),
            runs: Arc::new(|_| false),
            seen: Arc::default(),
            inputs: Arc::new(|_| {}),
            shutdown: Arc::default(),
            stopping: tokio::sync::watch::channel(false).0,
        }
    }

    /// Uses the desktop's process-wide cache for baseline and reference reads.
    #[must_use]
    pub fn with_history_cache(mut self, cache: Arc<catch_query::history::HistoryCache>) -> Self {
        self.history_cache = cache;
        self
    }

    /// Hands every turn's start and end to `observe`, in the order each connection's state changed;
    /// it returns whether the writer will record it. It runs while that state is locked, so it only
    /// enqueues.
    #[must_use]
    pub fn with_runs(mut self, observe: impl Fn(ChatRunEvent) -> bool + Send + Sync + 'static) -> Self {
        self.runs = Arc::new(observe);
        self
    }

    #[must_use]
    pub fn with_input_receipts(
        mut self,
        observe: impl Fn(catch_domain::InputReceipt) + Send + Sync + 'static,
    ) -> Self {
        self.inputs = Arc::new(observe);
        self
    }

    /// The turns this launch saw that the writer will record, as they stand now, though the writer
    /// may not have them yet. Read after `list`, so a turn a connection no longer runs is here.
    pub fn seen_runs(&self) -> Vec<ChatRun> {
        self.seen.list()
    }

    fn ensure_running(&self) -> Result<(), ChatError> {
        self.shutdown.check_admission().map_err(Into::into)
    }

    fn config(
        &self,
        adapters: &[SourceAdapter],
        agent: &str,
    ) -> Result<(launch::Config, AcpLaunch), ChatError> {
        let snapshot = self.maintenance_snapshot(adapters)?;
        let work = self.shutdown.admit()?;
        let result = launch::launch(adapters, agent).and_then(|(adapter, launch)| {
            let config = launch::config(&snapshot, &self.resources, adapter, &launch)?;
            self.same_maintenance_context(&snapshot)?;
            Ok((config, launch))
        });
        work.confirm();
        result
    }

    pub fn set_source_host(&self, host: HostEnv) {
        recover(&self.cli_context).replace(host);
    }

    fn host(&self) -> HostEnv {
        recover(&self.cli_context).host.clone()
    }

    /// Whether chat can start each agent this build offers chat with.
    pub fn capabilities(&self, adapters: &[SourceAdapter]) -> Vec<ChatCapability> {
        adapters
            .iter()
            .filter(|adapter| adapter.setup.chat.is_some())
            .map(|adapter| {
                let agent = adapter.id.as_str();
                let error = self.config(adapters, agent).err();
                let available = error.is_none();
                let (reason, setup_failure, shutdown) = match error {
                    Some(ChatError::Setup(failure)) => (None, Some(failure), None),
                    Some(ChatError::Shutdown(reason)) => (None, None, Some(reason)),
                    Some(error) => (Some(catch_domain::SystemText::of(&error)), None, None),
                    None => (None, None, None),
                };
                ChatCapability {
                    agent: agent.into(),
                    available,
                    reason,
                    setup_issue: setup_failure.as_ref().and_then(catch_domain::ChatSetupFailure::recovery),
                    setup_failure,
                    shutdown,
                }
            })
            .collect()
    }

    fn live(&self, state: State) -> Live {
        let (observe, seen) = (self.runs.clone(), self.seen.clone());
        let runs = Arc::new(move |event: ChatRunEvent| {
            // Only a start the writer refuses, as while another process holds it, is forgotten: what
            // the writer takes stays shown while its write waits or is tried again.
            seen.remember(&event);
            if !observe(event.clone()) {
                seen.forget(&event);
            }
        });
        Live {
            state: Mutex::new(state),
            changed: self.changed.clone(),
            runs,
            inputs: self.inputs.clone(),
            ended: Default::default(),
        }
    }

    pub fn snapshot(&self, id: &str) -> Result<ChatSnapshot, ChatError> {
        self.with(id, |slot| Ok(slot.live.snapshot()))
    }

    pub fn list(&self) -> Vec<ChatSnapshot> {
        recover(&self.slots).values().map(|s| s.live.summary()).collect()
    }

    pub fn changes(&self, id: &str, cursor: Option<u32>) -> Result<catch_domain::ChatDelta, ChatError> {
        self.with(id, |slot| Ok(slot.live.changes(cursor)))
    }

    pub fn cancel(&self, id: &str) -> Result<(), ChatError> {
        self.with(id, |slot| {
            self.ensure_running()?;
            slot.live.edit(|s| {
                if s.view.phase == ChatPhase::Running {
                    s.view.phase = ChatPhase::Cancelling;
                    s.stopping = true;
                }
                s.pending.clear();
            });
            slot.control
                .send(Control::Cancel)
                .map_err(|_| ChatError::Issue(catch_domain::ChatIssue::AgentStopped))
        })
    }

    pub fn respond(&self, id: &str, request_id: &str, answer_json: &str) -> Result<(), ChatError> {
        let answer: Value = serde_json::from_str(answer_json)?;
        self.with(id, |slot| {
            self.ensure_running()?;
            slot.live.edit(|s| {
                let pending = s
                    .pending
                    .get(request_id)
                    .ok_or(ChatError::Issue(catch_domain::ChatIssue::RequestFinished))?;
                requests::validate(&pending.request, &answer)?;
                let pending = s.pending.remove(request_id).expect("validated pending request");
                pending
                    .answer
                    .send(answer)
                    .map_err(|_| ChatError::Issue(catch_domain::ChatIssue::AnswerNoLongerExpected))
            })
        })
    }

    /// Test oracles inspect the retained payload independently of a possibly stale projection.
    #[cfg(test)]
    fn detail(&self, id: &str, entry_id: &str) -> Result<String, ChatError> {
        self.with(id, |slot| {
            slot.live
                .lock()
                .details
                .get(entry_id)
                .map(|detail| detail.text.clone())
                .ok_or(ChatError::Issue(catch_domain::ChatIssue::RuntimeContentUnavailable))
        })
    }

    /// Validate and read under one lock, even when UI metadata delivery trails the provider.
    pub fn detail_versioned(
        &self,
        id: &str,
        entry_id: &str,
        expected_revision: Option<&str>,
    ) -> Result<catch_domain::ChatDetail, ChatError> {
        let (raw, format, terminal, is_image) = self.with(id, |slot| {
            let state = slot.live.lock();
            let detail = state
                .details
                .get(entry_id)
                .ok_or(ChatError::Issue(catch_domain::ChatIssue::RuntimeContentUnavailable))?;
            let immutable_image = state
                .view
                .entries
                .iter()
                .any(|entry| entry.id == entry_id && entry.kind == catch_domain::ChatKind::Image);
            if detail.revision.as_deref() != expected_revision
                || (expected_revision.is_none() && !immutable_image)
            {
                return Err(ChatError::DetailChanged);
            }
            let raw = state.v2.detail_raw(entry_id, &detail.text).unwrap_or_else(|| detail.text.clone());
            Ok((raw, detail.format, detail.terminal.clone(), immutable_image))
        })?;
        Ok(catch_source::chat_detail::project(raw, format, terminal, is_image))
    }

    pub fn close(&self, id: &str) -> Result<(), ChatError> {
        let slot = recover(&self.slots)
            .remove(id)
            .ok_or(ChatError::Issue(catch_domain::ChatIssue::RuntimeClosed))?;
        slot.live.edit(|s| {
            s.pending.clear();
            s.stopping = true;
            s.view.phase = ChatPhase::Closed;
        });
        let _ = slot.control.send(Control::Close);
        Ok(())
    }

    fn with<T>(&self, id: &str, f: impl FnOnce(&Slot) -> Result<T, ChatError>) -> Result<T, ChatError> {
        let slots = recover(&self.slots);
        f(slots.get(id).ok_or(ChatError::Issue(catch_domain::ChatIssue::RuntimeClosed))?)
    }
}

impl Drop for Chats {
    fn drop(&mut self) {
        self.shutdown.close();
        self.stopping.send_replace(true);
        if let Some(operation) = self.cli_install.get_mut().unwrap_or_else(PoisonError::into_inner).as_ref() {
            operation.cancel();
        }
        for slot in self.slots.get_mut().unwrap_or_else(PoisonError::into_inner).values() {
            let _ = slot.control.send(Control::Close);
        }
    }
}

fn validate_prompt(text: &str) -> Result<(), ChatError> {
    if text.trim().is_empty() || text.len() > 1024 * 1024 {
        return Err(ChatError::Issue(catch_domain::ChatIssue::InvalidMessage));
    }
    Ok(())
}

fn now() -> i64 {
    catch_domain::clock::now()
}

pub fn redact_text(text: &str) -> ContextText {
    let result = catch_redact::redact(text);
    ContextText { markdown: result.text, masked: result.masked }
}
