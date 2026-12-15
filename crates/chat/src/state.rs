use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

use catch_domain::{
    ChatDelta, ChatEntry, ChatFailure, ChatImageSender, ChatIssue, ChatKind, ChatPhase, ChatReplyStage,
    ChatRequest, ChatRunEnd, ChatRunEvent, ChatSnapshot,
};
use serde_json::Value;
use tokio::sync::{Notify, oneshot};

use super::ChatError;

pub(super) const MEMORY_LIMIT: usize = catch_query::history::HISTORY_BUDGET + 64 * 1024 * 1024;

pub(super) struct Pending {
    pub request: ChatRequest,
    pub answer: oneshot::Sender<Value>,
}

/// Retained detail and its visible entry share one budget admission and matching identity.
pub(super) struct RetainedDetail {
    pub text: String,
    pub revision: Option<String>,
    pub format: Option<catch_domain::ChatDetailFormat>,
    pub terminal: Option<catch_domain::ChatTerminal>,
}

pub(super) struct State {
    pub view: ChatSnapshot,
    pub details: HashMap<String, RetainedDetail>,
    /// Byte boundaries before each retained terminal's exit facts; bodies live only in `details`.
    pub terminal_output: HashMap<String, usize>,
    pub pending: HashMap<String, Pending>,
    pub next_request: u32,
    pub next_detail_revision: u64,
    pub bytes: usize,
    pub initial_prompt: Option<String>,
    pub protocol_v2: bool,
    pub observing_foreground: bool,
    pub v2: crate::runtime_v2::projection::Projection,
    /// The adapter's reason for refusing a conversation another client is writing (`AcpLaunch`).
    pub occupied_reason: Option<&'static str>,
    /// How the running turn ended, when the runtime knows better than the phase alone.
    pub run_end: Option<ChatRunEnd>,
    /// The user asked to stop the running turn or closed its conversation.
    pub stopping: bool,
    pub changes: super::changes::Changes,
    /// A recorded baseline owns past entries; ACP loading only restores its agent state.
    pub recorded_history: bool,
    /// Entries before this boundary cannot be appended to or reclassified by a live turn.
    pub live_start: usize,
    /// Tests stand in for a defect in the protocol code: the next session update panics while
    /// the state is locked.
    #[cfg(test)]
    pub panic_on_update: bool,
}

pub(super) struct Live {
    /// Locked through [`Live::lock`], which ends the conversation if a panic interrupted an edit.
    pub state: Mutex<State>,
    pub changed: Arc<dyn Fn() + Send + Sync>,
    pub runs: Arc<dyn Fn(ChatRunEvent) + Send + Sync>,
    pub inputs: Arc<dyn Fn(catch_domain::InputReceipt) + Send + Sync>,
    /// Woken on a poisoned state or fatal protocol projection failure, so the process owner
    /// stops the connection and agent even when another thread detected the failure.
    pub ended: Notify,
}

impl Live {
    /// The state, also after a panic interrupted whoever held it. That edit may be half-applied (an
    /// entry without its change record or budget, a turn start not handed on), so the conversation
    /// cannot go on: it ends as failed, its requests are retired and its chat thread is woken. Reads
    /// keep working, so the UI can show the failure and offer to reconnect from the agent's history.
    pub fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|poisoned| {
            self.state.clear_poison();
            tracing::warn!("ending a native chat whose state a panicking thread held");
            let mut state = poisoned.into_inner();
            let was_running = running(&state.view.phase);
            state.end_after_panic();
            if let Some(run) = state.run_event(was_running) {
                (self.runs)(run);
            }
            self.ended.notify_one();
            state
        })
    }

    pub fn edit<T>(&self, f: impl FnOnce(&mut State) -> T) -> T {
        let result = {
            let mut state = self.lock();
            let was_running = running(&state.view.phase);
            let result = f(&mut state);
            // Handed on under the lock, so a turn's end never reaches the writer before its start
            // when another thread ends it at once; `runs` only enqueues. Before the UI hears of the
            // change, so what it asks next already sees the turn.
            if let Some(run) = state.run_event(was_running) {
                (self.runs)(run);
            }
            result
        };
        (self.changed)();
        result
    }

    pub fn identity(&self) -> (ChatPhase, Option<String>) {
        let state = self.lock();
        (state.view.phase.clone(), state.view.session_id.clone())
    }
    pub fn snapshot(&self) -> ChatSnapshot {
        let state = self.lock();
        let mut view = state.view.clone();
        view.streaming_entry_id = state.streaming_entry_id();
        view.requests = state.pending.values().map(|p| p.request.clone()).collect();
        view.requests.sort_by(|a, b| a.id.cmp(&b.id));
        view
    }

    pub fn summary(&self) -> ChatSnapshot {
        self.lock().summary()
    }

    pub fn changes(&self, cursor: Option<u32>) -> ChatDelta {
        let state = self.lock();
        let mut view = state.summary();
        view.streaming_entry_id = state.streaming_entry_id();
        state.changes.read(cursor, &state.view, view)
    }

    pub fn fail(&self, error: ChatError) {
        let _ = self.end_with_error(ChatPhase::Failed, error);
    }

    /// Returns only a newly installed failure, so cleanup cannot claim an earlier error.
    pub(super) fn end_with_error(&self, phase: ChatPhase, error: ChatError) -> Option<ChatFailure> {
        self.install_error(phase, error, false)
    }

    /// An unconfirmed process exit remains visible even after the user closed the conversation.
    pub(super) fn end_with_process_error(&self, error: ChatError) -> Option<ChatFailure> {
        self.install_error(ChatPhase::Failed, error, true)
    }

    fn install_error(&self, phase: ChatPhase, error: ChatError, process_owner: bool) -> Option<ChatFailure> {
        self.edit(|s| {
            // Late protocol errors cannot replace a close; process ownership failures must remain visible.
            if s.view.phase == ChatPhase::Occupied || (s.view.phase == ChatPhase::Closed && !process_owner) {
                return None;
            }
            s.view.phase = phase;
            let installed = s.view.error.is_none().then(|| ChatFailure::from(error));
            if let Some(error) = &installed {
                s.view.error = Some(error.clone());
            }
            s.pending.clear();
            installed
        })
    }

    pub fn request(&self, mut request: ChatRequest) -> oneshot::Receiver<Value> {
        let (answer, receive) = oneshot::channel();
        self.edit(|s| {
            s.next_request += 1;
            request.id = format!("{}-{}", s.view.runtime_id, s.next_request);
            s.pending.insert(request.id.clone(), Pending { request, answer });
        });
        receive
    }
}

impl State {
    pub(super) fn summary(&self) -> ChatSnapshot {
        let view = &self.view;
        let mut requests: Vec<_> = self.pending.values().map(|p| p.request.clone()).collect();
        requests.sort_by(|a, b| a.id.cmp(&b.id));
        ChatSnapshot {
            runtime_id: view.runtime_id.clone(),
            agent: view.agent.clone(),
            session_id: view.session_id.clone(),
            cwd: view.cwd.clone(),
            phase: view.phase.clone(),
            turn: view.turn,
            can_steer: view.can_steer,
            streaming_entry_id: None,
            entries: Vec::new(),
            history_notice: view.history_notice.clone(),
            requests,
            error: view.error.clone(),
            auth_required: view.auth_required,
            stop_reason: view.stop_reason.clone(),
        }
    }
    fn end_after_panic(&mut self) {
        self.pending.clear();
        // A conversation that already ended keeps how it ended; its chat thread is stopping.
        if !crate::inactive(&self.view.phase) {
            self.view.phase = ChatPhase::Failed;
            self.view.error = Some(ChatFailure::ChatIssue { reason: ChatIssue::RuntimePanicked });
        }
    }

    /// Taking a submitted first prompt and marking its turn running share one state lock, so a
    /// shutdown check never sees the handoff as an idle connection between those steps.
    pub fn begin_initial_prompt(&mut self) -> Result<Option<String>, ChatError> {
        let Some(text) = self.initial_prompt.take() else { return Ok(None) };
        self.view.turn += 1;
        self.prompt(&text)?;
        self.view.phase = ChatPhase::Running;
        Ok(Some(text))
    }

    pub fn prompt(&mut self, text: &str) -> Result<(), ChatError> {
        self.live_start = self.view.entries.len();
        self.reserve(text.len() + 256)?;
        let id = format!("prompt-{}", self.view.turn);
        self.view.entries.push(entry(id, ChatKind::User, text.into()));
        self.changes.record(self.view.entries.len() - 1, None);
        self.settle_prompt()
    }
    pub fn reserve_steer(&mut self, text: &str) -> Result<(), ChatError> {
        let bytes = text.len() + 256;
        if self.bytes.saturating_add(bytes) > MEMORY_LIMIT {
            return Err(ChatError::Issue(catch_domain::ChatIssue::NoSpaceForMessage));
        }
        self.reserve(bytes)
    }

    pub fn settle_steer(&mut self, text: String, injected: bool) {
        if injected {
            let id = format!("steer-{}-{}", self.view.turn, self.view.entries.len());
            self.view.entries.push(entry(id, ChatKind::User, text));
            self.changes.record(self.view.entries.len() - 1, None);
        } else {
            self.bytes = self.bytes.saturating_sub(text.len() + 256);
        }
    }
    pub fn new(view: ChatSnapshot) -> Self {
        Self {
            view,
            details: HashMap::new(),
            terminal_output: HashMap::new(),
            pending: HashMap::new(),
            next_request: 0,
            next_detail_revision: 0,
            bytes: 0,
            initial_prompt: None,
            protocol_v2: false,
            observing_foreground: false,
            v2: Default::default(),
            occupied_reason: None,
            run_end: None,
            stopping: false,
            changes: Default::default(),
            recorded_history: false,
            live_start: 0,
            #[cfg(test)]
            panic_on_update: false,
        }
    }

    /// A turn starts when the phase becomes running and ends when it stops being running. A turn
    /// that stops by closing without the user asking is Catch quitting; its next launch records it.
    fn run_event(&mut self, was_running: bool) -> Option<ChatRunEvent> {
        let is_running = running(&self.view.phase);
        let ending = match (was_running, is_running) {
            (false, true) => {
                self.stopping = false;
                self.run_end = None;
                None
            }
            (true, false) => {
                let end = self.run_end.take();
                let end = if self.stopping {
                    Some(ChatRunEnd::Stopped)
                } else if end.is_some() {
                    end
                } else if self.view.phase == ChatPhase::Failed {
                    Some(ChatRunEnd::Lost {
                        reason: self.view.error.clone().unwrap_or_else(|| {
                            catch_domain::ChatFailure::Diagnostic { message: String::new() }
                        }),
                    })
                } else {
                    None
                };
                Some(end?)
            }
            _ => return None,
        };
        let agent = self.view.agent.clone();
        let session_id = self.view.session_id.clone()?;
        let at = crate::now();
        Some(match ending {
            None => ChatRunEvent::Started { agent, session_id, at },
            Some(end) => ChatRunEvent::Ended { agent, session_id, at, end },
        })
    }

    pub fn text(&mut self, kind: ChatKind, text: &str) -> Result<(), ChatError> {
        self.text_chunk(kind, text, None)
    }

    pub fn mark_final_reply(&mut self) {
        let Some(index) = self.changes.latest_index() else { return };
        // A tool result can update an earlier row. Use the last recorded update as well as its
        // position so an earlier message cannot stand in for a textless completion.
        if index >= self.live_start && index + 1 == self.view.entries.len() {
            let reply = &mut self.view.entries[index];
            if reply.kind == ChatKind::Assistant && !reply.text.trim().is_empty() {
                reply.reply_stage = Some(ChatReplyStage::Final);
                self.changes.record(index, Some(reply.text.len()));
            }
        }
    }

    pub fn update(&mut self, update: &Value) -> Result<(), ChatError> {
        #[cfg(test)]
        assert!(!std::mem::take(&mut self.panic_on_update), "injected chat runtime panic");
        let kind = string(update, "sessionUpdate");
        if !self.protocol_v2
            && self.recorded_history
            && self.view.phase == ChatPhase::Connecting
            && matches!(
                kind.as_str(),
                "user_message_chunk"
                    | "agent_message_chunk"
                    | "agent_thought_chunk"
                    | "tool_call"
                    | "tool_call_update"
                    | "plan"
            )
        {
            // Session configuration is handled independently; only replayed transcript updates
            // enter this reducer. Permissions and questions use their own request callbacks.
            return Ok(());
        }
        if kind == "user_message_chunk" && self.view.phase != ChatPhase::Connecting {
            // Sent prompts are already present; agents may echo them during the live turn.
            return Ok(());
        }
        if kind != "user_message_chunk" || update["content"]["type"] != "text" {
            self.settle_prompt()?;
        }
        match kind.as_str() {
            "user_message_chunk" | "agent_message_chunk" | "agent_thought_chunk" => {
                let content = &update["content"];
                let role = match kind.as_str() {
                    "user_message_chunk" => ChatKind::User,
                    "agent_thought_chunk" => ChatKind::Thought,
                    _ => ChatKind::Assistant,
                };
                if content["type"] == "text" {
                    if let Some(id) = update["messageId"].as_str() {
                        self.text_chunk(role, &string(content, "text"), Some(id))?;
                    } else {
                        self.text(role, &string(content, "text"))?;
                    }
                } else if content["type"] == "image" && role != ChatKind::Thought {
                    let sender = if role == ChatKind::User {
                        ChatImageSender::User
                    } else {
                        ChatImageSender::Assistant
                    };
                    let id = format!("image-{}", self.view.entries.len());
                    let data = content["mimeType"].as_str().zip(content["data"].as_str());
                    let message_id = update["messageId"].as_str();
                    let owner =
                        message_id
                            .and_then(|id| {
                                self.view.entries.iter().skip(self.live_start).rev().find(|entry| {
                                    entry.kind == role && entry.message_id.as_deref() == Some(id)
                                })
                            })
                            .map(|entry| entry.id.clone());
                    let mut image = catch_source::history::image(id.clone(), sender, owner, data, 0);
                    image.entry.message_id = message_id.map(str::to_owned);
                    self.reserve(
                        image.detail.as_ref().map_or(0, String::len) + message_id.map_or(0, str::len) + 256,
                    )?;
                    if let Some(detail) = image.detail {
                        self.details.insert(
                            id,
                            RetainedDetail { text: detail, revision: None, format: None, terminal: None },
                        );
                    }
                    self.view.entries.push(image.entry);
                    self.changes.record(self.view.entries.len() - 1, None);
                }
            }
            "tool_call" | "tool_call_update" => self.tool(update)?,
            "plan" => {
                let text = update["entries"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|e| format!("[{}] {}", string(e, "status"), string(e, "content")))
                    .collect::<Vec<_>>()
                    .join("\n");
                let id = format!("plan-{}", self.view.turn);
                self.bytes = self.bytes.saturating_sub(
                    self.view.entries.iter().find(|e| e.id == id).map_or(0, |e| e.text.len()),
                );
                self.reserve(text.len() + 256)?;
                if let Some(index) = self.view.entries.iter().position(|e| e.id == id) {
                    self.view.entries[index].text = text;
                    self.changes.record(index, None);
                } else {
                    self.view.entries.push(entry(id, ChatKind::Plan, text));
                    self.changes.record(self.view.entries.len() - 1, None);
                }
            }
            _ => {}
        }
        Ok(())
    }

    pub(super) fn reserve(&mut self, bytes: usize) -> Result<(), ChatError> {
        self.bytes = self.bytes.saturating_add(bytes);
        if self.bytes > MEMORY_LIMIT {
            return Err(ChatError::Issue(catch_domain::ChatIssue::MemoryLimit));
        }
        Ok(())
    }
}

pub(super) fn string(value: &Value, key: &str) -> String {
    value[key].as_str().unwrap_or_default().to_owned()
}

pub(super) fn entry(id: String, kind: ChatKind, text: String) -> ChatEntry {
    ChatEntry {
        id,
        source_aliases: Default::default(),
        message_id: None,
        kind,
        title: String::new(),
        text,
        status: String::new(),
        detail_bytes: 0,
        preview_truncated: None,
        detail_revision: None,
        detail_format: None,
        terminal: None,
        has_file_diff: None,
        image: None,
        reply_stage: None,
        tool: None,
        notice: None,
        unavailable_bytes: 0,
        paths: Vec::new(),
        at: None,
    }
}

fn running(phase: &ChatPhase) -> bool {
    matches!(phase, ChatPhase::Running | ChatPhase::Cancelling)
}

#[cfg(test)]
mod run_tests;
