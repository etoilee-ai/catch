//! What the writer reports changed, pushed to the browsers listening at `GET /events` as the
//! desktop emits `DataChanged`: the changes and the receipts of the edits in the batch. The UI
//! refreshes from these, and an edit it made waits for its receipt (`writeAndWaitForReads`).

use std::collections::BTreeMap;
use std::sync::mpsc::{Receiver, SyncSender, TrySendError, sync_channel};
use std::sync::{Arc, Mutex, PoisonError};

use catch_domain::{Changes, HostEnv};
use catch_engine::SyncReport;
use catch_engine::writer::Shell;
use catch_source::SourceAdapter;
use serde_json::json;

/// Announcements a listener has not read yet; a listener that falls further behind misses some.
const BACKLOG: usize = 64;

/// What the server tells the browsers listening.
#[derive(Debug, Clone)]
pub enum Announcement {
    /// The JSON of a `DataChanged`.
    Data(String),
    /// A live chat changed, as the desktop emits `ChatChanged`.
    Chat,
}

impl Announcement {
    /// The `DataChanged` JSON, if this is one.
    #[cfg(test)]
    pub fn data(self) -> Option<String> {
        match self {
            Self::Data(data) => Some(data),
            Self::Chat => None,
        }
    }
}

#[derive(Default)]
pub struct Events {
    listeners: Mutex<Vec<SyncSender<Announcement>>>,
}

impl Events {
    /// The announcements from now on.
    pub fn subscribe(&self) -> Receiver<Announcement> {
        let (sender, receiver) = sync_channel(BACKLOG);
        self.listeners.lock().unwrap_or_else(PoisonError::into_inner).push(sender);
        receiver
    }

    pub fn publish(&self, changes: Changes, receipts: &[String]) {
        self.send(&Announcement::Data(
            json!(catch_domain::DataChanged { changes, receipts: receipts.to_vec() }).to_string(),
        ));
    }

    pub fn publish_chat(&self) {
        self.send(&Announcement::Chat);
    }

    fn send(&self, announcement: &Announcement) {
        let mut listeners = self.listeners.lock().unwrap_or_else(PoisonError::into_inner);
        listeners.retain(|listener| {
            !matches!(listener.try_send(announcement.clone()), Err(TrySendError::Disconnected(_)))
        });
    }
}

/// The writer's view of the server: the agent files to read, if any, and what changed goes to the
/// browsers listening.
pub struct Forward {
    pub events: Arc<Events>,
    /// The agent home the adapters read, configured by the saved source directories as the
    /// desktop's are; `None` when the store holds parsed conversations and no files back them.
    pub agent_home: Option<HostEnv>,
    /// What the server's parsers stop on (`crate::faults`).
    pub faults: Arc<crate::faults::Faults>,
}

impl Shell for Forward {
    fn configure(&self, directories: &BTreeMap<String, String>) -> Arc<[SourceAdapter]> {
        match &self.agent_home {
            Some(host) => {
                self.faults.adapters(catch_registry::configured_adapters(host, directories).1).into()
            }
            None => Arc::new([]),
        }
    }

    fn skill_host(&self, directories: &BTreeMap<String, String>) -> Option<HostEnv> {
        self.agent_home.as_ref().map(|host| catch_registry::configured_host(host, directories))
    }

    fn changed(&self, changes: Changes) {
        self.events.publish(changes, &[]);
    }

    fn edits_changed(&self, changes: Changes, receipts: Vec<String>) {
        self.events.publish(changes, &receipts);
    }

    fn synced(&self, _report: &SyncReport) {}
}
