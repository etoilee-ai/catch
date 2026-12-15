//! A connection keeps its source baseline while the agent restores execution state.
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;

use catch_domain::{ChatPhase, ChatSnapshot};
use catch_query::history::HistoryError;
use catch_source::SourceAdapter;
use catch_store::Reader;
use tokio::sync::mpsc;

use super::{
    ChatBaseline, ChatError, Chats, Slot, check_slots, check_working_directory, reclaim_inactive_slot,
    recover, runtime, state::State,
};

impl Chats {
    /// Opening is keyed by source identity: a repeated click attaches to the existing process.
    pub fn open(
        &self,
        adapters: &[SourceAdapter],
        reader: &Reader,
        agent: &str,
        session_id: &str,
    ) -> Result<ChatSnapshot, ChatError> {
        self.open_with_history(adapters, reader, agent, session_id, || {
            match self.history_cache.read_scoped(adapters, reader, agent, session_id, None) {
                Ok(history) => Ok(ChatBaseline::Recorded(history)),
                Err(HistoryError::Unavailable(reason)) => Ok(ChatBaseline::Replay { reason }),
                Err(HistoryError::Store(error)) => Err(ChatError::Store(error)),
            }
        })
    }

    pub(super) fn open_with_history(
        &self,
        adapters: &[SourceAdapter],
        reader: &Reader,
        agent: &str,
        session_id: &str,
        load_history: impl FnOnce() -> Result<ChatBaseline, ChatError>,
    ) -> Result<ChatSnapshot, ChatError> {
        {
            let slots = recover(&self.slots);
            self.ensure_running()?;
            if let Some(view) = check_slots(&slots, agent, Some(session_id))? {
                return Ok(view);
            }
        }
        let session = reader
            .session(agent, session_id)?
            .ok_or(ChatError::History(catch_domain::HistoryIssue::ConversationRemoved))?;
        let adapter = adapters.iter().find(|a| a.id.as_str() == agent);
        let is_source_file = |path: &Path| {
            catch_source::assert_test_source_path(path);
            path.is_file()
        };
        if !reader.session_files(agent, session_id)?.iter().any(|file| {
            let path = Path::new(&file.path);
            adapter.map_or_else(
                || is_source_file(path),
                |a| a.reader.source_path(path).is_ok_and(|p| is_source_file(&p)),
            )
        }) {
            return Err(ChatError::Issue(catch_domain::ChatIssue::ArchivedOnly));
        }
        let cwd = session.cwd.ok_or(ChatError::NoDirectory)?;
        let history = load_history()?;
        self.start(adapters, agent, &cwd, Some(session_id.to_owned()), None, Some(history))
    }

    pub(super) fn start(
        &self,
        adapters: &[SourceAdapter],
        agent: &str,
        cwd: &str,
        session_id: Option<String>,
        initial_prompt: Option<String>,
        history: Option<ChatBaseline>,
    ) -> Result<ChatSnapshot, ChatError> {
        {
            let slots = recover(&self.slots);
            self.ensure_running()?;
            if let Some(view) = check_slots(&slots, agent, session_id.as_deref())? {
                return Ok(view);
            }
        }
        // Installation writes and launching a new process cannot overlap.
        let _maintenance = self
            .cli_maintenance
            .try_read()
            .map_err(|_| ChatError::Issue(catch_domain::ChatIssue::NotReady))?;
        check_working_directory(cwd)?;
        // The CLI version probe can wait on a subprocess. Live chats must stay responsive.
        let config = self.config(adapters, agent);
        let mut slots = recover(&self.slots);
        self.ensure_running()?;
        // The set can change while we check the adapter.
        if let Some(view) = check_slots(&slots, agent, session_id.as_deref())? {
            return Ok(view);
        }
        let (config, launch) = config?;
        let runtime_id = self.sequence.fetch_add(1, Ordering::Relaxed).to_string();
        let view = ChatSnapshot {
            runtime_id: runtime_id.clone(),
            agent: agent.into(),
            session_id,
            cwd: cwd.into(),
            phase: ChatPhase::Connecting,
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
        let mut state = State::new(view);
        if let Some(history) = history {
            state.seed_baseline(history)?;
        }
        let view = state.view.clone();
        state.initial_prompt = initial_prompt;
        state.protocol_v2 = launch.protocol == catch_source::acp::AcpProtocol::V2
            && self.host().var_os(launch.adapter_override).is_none();
        state.occupied_reason = launch.occupied_reason;
        let live = Arc::new(self.live(state));
        let (control, receive) = mpsc::unbounded_channel();
        let mut work = self.shutdown.admit()?;
        self.track_cli_process(agent, &runtime_id, work.completion());
        runtime::start(config, live.clone(), receive, self.stopping.subscribe(), work)?;
        reclaim_inactive_slot(&mut slots);
        slots.insert(runtime_id, Slot { live, control });
        Ok(view)
    }
}
