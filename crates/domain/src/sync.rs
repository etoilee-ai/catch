//! What the background writer's sync is doing, as an app shows it. Every reason here is a code
//! with the facts its sentence needs: the app words it in the user's language.

use serde::{Deserialize, Serialize};

use crate::{EngineIssue, ReadProblem, SystemText};

/// What the background sync is doing, for the UI to show.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum SyncState {
    /// Sync has not finished once yet.
    Starting,
    /// `catch sync` holds the writer lock; the app takes over when it is done.
    WaitingForWriter,
    /// A sync with much to read, such as the first, has gone through `done` of `total` files;
    /// what it read so far is already shown, newest first.
    Importing { done: u32, total: u32 },
    /// The files are read, and Catch parses again what it read before, such as after an update
    /// changed how it reads an agent's records: `done` of `total` files so far, the most recent
    /// conversations first. What was read before shows as the earlier parse left it until then.
    Reindexing { done: u32, total: u32 },
    /// The last sync finished at this time (milliseconds since 1970).
    Synced { at: f64 },
    /// The last sync finished at `at`, but some sources could not be read; what they hold is
    /// missing until fixed. Isolated versions wait for a source change or explicit user retry.
    SyncedWithErrors { at: f64, unread: Unread },
    /// The reason is shown alongside any data already read. `recovery` is set when the archive or
    /// settings is damaged and Catch can recover it from its backups once the user agrees
    /// (ADR-0008).
    Failed { reason: SyncFailure, retryable: bool, recovery: Option<StoreRecovery> },
}

impl SyncState {
    /// A failure that offers no recovery; only the recovery offer sets one.
    pub fn failed(reason: SyncFailure, retryable: bool) -> Self {
        Self::Failed { reason, retryable, recovery: None }
    }

    /// Whether the user can ask for another attempt now: the last one hit a problem that may clear up.
    pub fn can_retry(&self) -> bool {
        matches!(self, Self::Failed { retryable: true, .. } | Self::SyncedWithErrors { .. })
    }
}

/// A step of the background writer's work, which the app names when one has run for long.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum SyncStage {
    /// Opening, checking or reading Catch's own data.
    Open,
    /// Listing an agent's session files, or watching the directories they are in.
    Discover,
    /// Reading one of an agent's session files.
    Read,
    /// Bringing the index up to date with what the archive holds.
    Index,
    /// Grouping conversations into projects by their working directories.
    Group,
    /// Finding and reading the documents agents wrote.
    Documents,
    /// Writing the daily backup of Catch's data.
    Backup,
    /// Writing a change the user made.
    Edits,
}

/// The step sync has been on for long, which the app says sync is stuck on. Catch does not stop a
/// step; it ends when the system lets it, such as when a drive answers again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct SyncStall {
    pub stage: SyncStage,
    /// The agent whose files the step works on, by id, when it works on one agent's.
    pub agent: Option<String>,
    /// How long the step has run, in whole minutes, leaving out the time the computer slept.
    pub minutes: u32,
    /// Changes the user made wait until the step ends.
    pub edits_waiting: bool,
}

/// Why file changes wait for periodic sync; system diagnostics are separate from UI wording.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "code", rename_all = "snake_case")]
pub enum WatchProblem {
    Start { detail: SystemText },
    Path { path: String, detail: SystemText },
}

/// What recovering Catch's damaged archive or settings would do, for the user to agree to.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct StoreRecovery {
    /// When the backup the damaged data goes back to was written (milliseconds since 1970). `None`
    /// when only the archive's unreadable parts are copied back from backups and nothing goes back.
    pub restore_at: Option<f64>,
    /// Conversations part of which no backup holds readable. Catch drops what it holds of each and
    /// reads it again from the agent's file while the agent keeps that file.
    pub dropped: Vec<DroppedConversation>,
}

/// A conversation a recovery drops and reads again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct DroppedConversation {
    /// The agent whose conversation it is, by id.
    pub agent: String,
    /// The user's first prompt, which is the conversation's title; `None` when Catch has not
    /// read which conversation the file belongs to.
    pub title: Option<String>,
    /// The agent's file of the conversation.
    pub path: String,
}

/// Why sync stopped.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "code", rename_all = "snake_case")]
pub enum SyncFailure {
    /// A reason classified by the store.
    Store { reason: StoreFailure },
    /// A condition classified by the engine.
    Engine { reason: EngineIssue },
    /// Catch is stopping, for an update or to quit, and takes no new work.
    Stopping,
    /// The sync thread panicked again after its restarts; nothing syncs or is written until the
    /// user retries or Catch reopens.
    Stopped,
}

/// A storage failure with the facts needed to show a reason and what to do next.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "code", rename_all = "snake_case")]
pub enum StoreFailure {
    Locked {
        path: String,
    },
    NewerSchema {
        path: String,
        migration: String,
    },
    MigrationChanged {
        path: String,
        migration: String,
    },
    OlderSchema {
        path: String,
    },
    Missing {
        path: String,
    },
    Damaged {
        path: String,
    },
    NoBackup {
        path: String,
    },
    RecoveryChanged,
    RestartRequired,
    RecoveryBlocked {
        cause: Box<StoreFailure>,
    },
    Corrupt {
        detail: String,
    },
    /// Another connection was still writing when SQLite's wait ran out; trying again shortly helps.
    Busy,
    /// The disk that holds Catch's data has no space left: trying again helps once the user frees
    /// some, and reopening Catch does not.
    DiskFull {
        /// What SQLite or the OS said.
        detail: SystemText,
    },
    /// Diagnostic text from the OS or SQLite.
    System {
        detail: SystemText,
    },
}

/// The sources a finished sync could not read: the first of them, and what holds for all of them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Unread {
    /// The first file that could not be read.
    pub path: String,
    /// The agent whose file it is, by id.
    pub agent: String,
    /// Every agent with a file that could not be read, by id, in the order of their first failure;
    /// `agent` comes first. `count` counts all of their files.
    pub agents: Vec<String>,
    /// Why the first file could not be read.
    pub problem: ReadProblem,
    /// How many files could not be read, at least one.
    pub count: u32,
    /// Some were isolated: they are read again once fixed and the user retries or rescans.
    pub quarantined: bool,
    /// Some were not isolated: the next sync tries them again.
    pub retried: bool,
}

/// Why a change the user made was not written, decided before it ran.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "code", rename_all = "snake_case")]
pub enum WriteRefusal {
    /// `catch sync` holds the writer lock; the change can be made once it is done.
    WriterBusy,
    /// Catch cannot open its own data, for `reason`.
    StoreFailed { reason: SyncFailure },
    /// Catch is still opening its data.
    Opening,
    /// The sync thread has ended, so nothing more is written until Catch reopens.
    SyncStopped,
    /// The sync stopped after restarting several times; changes are written again once the user
    /// retries it.
    SyncPaused,
}

impl WriteRefusal {
    /// Why a change cannot be written while sync is in `state`.
    pub fn from_state(state: &SyncState) -> Self {
        match state {
            SyncState::WaitingForWriter => Self::WriterBusy,
            SyncState::Failed { reason, .. } => Self::StoreFailed { reason: reason.clone() },
            _ => Self::Opening,
        }
    }
}

/// What changed of what an app shows, so it reads again only what that can affect (ADR-0002 §2).
/// Whoever writes the change names it; one announcement can name several.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Changes {
    /// What the sync is doing: its state, its progress and when it last finished.
    pub sync: bool,
    /// What the archive and the index hold: conversations, their projects, artifacts, prompts and
    /// what search finds. A sync that wrote any of it says so, as does the writer when it opens.
    pub data: bool,
    /// A change the user made: settings, sources, exclusions, projects' names, merges and
    /// placements, 常用, and whether a chat's last turn was seen.
    pub edits: bool,
    /// A native chat turn Catch ran started or ended (要处理).
    pub chats: bool,
    /// Why changes to the agents' files wait for the periodic sync.
    pub watch: bool,
    /// Local document bodies changed; only search results need to be read again.
    #[serde(default)]
    pub bodies: bool,
}

impl Changes {
    pub const NONE: Self =
        Self { sync: false, data: false, edits: false, chats: false, watch: false, bodies: false };
    pub const SYNC: Self = Self { sync: true, ..Self::NONE };
    pub const DATA: Self = Self { data: true, ..Self::NONE };
    pub const EDITS: Self = Self { edits: true, ..Self::NONE };
    pub const CHATS: Self = Self { chats: true, ..Self::NONE };
    pub const BODIES: Self = Self { bodies: true, ..Self::NONE };
    pub const WATCH: Self = Self { watch: true, ..Self::NONE };

    /// What either names.
    #[must_use]
    pub const fn and(self, other: Self) -> Self {
        Self {
            sync: self.sync || other.sync,
            data: self.data || other.data,
            edits: self.edits || other.edits,
            chats: self.chats || other.chats,
            watch: self.watch || other.watch,
            bodies: self.bodies || other.bodies,
        }
    }

    pub fn any(self) -> bool {
        self != Self::NONE
    }
}

/// Announces which reads changed and which edits the writer accepted in this batch.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct DataChanged {
    pub changes: Changes,
    pub receipts: Vec<String>,
}
