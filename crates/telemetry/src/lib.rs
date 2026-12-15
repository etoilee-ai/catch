//! Anonymous diagnostics and usage statistics (ADR-0009). Records hold only catalogued codes,
//! closed values and buckets (docs/TELEMETRY.md); they wait in an outbox in the data directory and
//! go straight to PostHog from Rust. Nothing here ever changes a business result.

mod outbox;
mod store;
mod upload;
mod usage;

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use catch_domain::{BuildChannel, ChatRunEnd, HostEnv, Language, Millis, TelemetrySettings, TelemetryStream};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::outbox::Outbox;
use crate::store::Identities;
pub use crate::upload::{Post, Ureq};
pub use crate::usage::{ArtifactShown, TurnOutcome, Usage, catalog};

/// Where reports go. Release workflows pass both at build time; a build without them, every
/// local and CI build among them, records and sends nothing.
#[derive(Clone, Debug)]
pub struct Config {
    pub token: String,
    pub host: String,
}

impl Config {
    pub fn built_in() -> Option<Self> {
        let token = option_env!("CATCH_POSTHOG_TOKEN").filter(|value| !value.is_empty())?;
        let host = option_env!("CATCH_POSTHOG_HOST").filter(|value| !value.is_empty())?;
        Some(Self { token: token.to_owned(), host: host.trim_end_matches('/').to_owned() })
    }
}

/// The two streams. Each has its own identifier, outbox and upload timer, so no request or stored
/// field joins diagnostics to usage.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Usage,
    Error,
}

impl Kind {
    const ALL: [Self; 2] = [Self::Usage, Self::Error];

    fn name(self) -> &'static str {
        match self {
            Self::Usage => "usage",
            Self::Error => "error",
        }
    }

    fn index(self) -> usize {
        match self {
            Self::Usage => 0,
            Self::Error => 1,
        }
    }
}

/// The common properties of docs/TELEMETRY.md, recorded with each event when it happens.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Common {
    pub(crate) app_version: String,
    pub(crate) channel: String,
    pub(crate) os: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) os_major: Option<u64>,
    pub(crate) arch: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) ui_language: Option<String>,
}

impl Common {
    /// This process's properties. The UI language joins once the UI reports it.
    fn of_this_process(app_version: &str, channel: BuildChannel) -> Self {
        let os = match std::env::consts::OS {
            "macos" => "macos",
            "windows" => "windows",
            _ => "linux",
        };
        let os_major = match os_info::get().version() {
            os_info::Version::Semantic(major, _, build) => Some(os_major(os, *major, *build)),
            _ => None,
        };
        Self {
            app_version: app_version.to_owned(),
            channel: channel_name(channel).to_owned(),
            os: os.to_owned(),
            os_major,
            arch: std::env::consts::ARCH.to_owned(),
            ui_language: None,
        }
    }
}

/// Windows 11 still reports major version 10; only its build number, 22000 and later, tells
/// them apart.
fn os_major(os: &str, major: u64, build: u64) -> u64 {
    if os == "windows" && major == 10 && build >= 22_000 { 11 } else { major }
}

fn channel_name(channel: BuildChannel) -> &'static str {
    match channel {
        BuildChannel::Dev => "dev",
        BuildChannel::Nightly => "nightly",
        BuildChannel::Internal => "internal",
        BuildChannel::Stable => "stable",
    }
}

/// How many times a record tries the outbox, 2 ms apart, before it is dropped.
const RECORD_ATTEMPTS: usize = 250;

/// A handle shared by the runtime log, the shell and the uploader threads.
#[derive(Clone)]
pub struct Telemetry {
    inner: Arc<Inner>,
}

struct Inner {
    config: Config,
    common: Common,
    identities: Identities,
    outbox: Mutex<Outbox>,
    /// Held by a stream's upload from its switch check until its request is answered, and by
    /// [`Telemetry::set`], so once turning a stream off returns, none of its records is sent.
    /// Taken before `outbox`, never while holding it.
    sending: [Mutex<()>; 2],
    /// The UI's language once it reports it; recorded with each later event.
    ui_language: Mutex<Option<String>>,
    /// When each native chat turn now running started, by agent and session, for its duration.
    turns: Mutex<HashMap<(String, String), Millis>>,
    clock: fn() -> Millis,
}

/// Opens telemetry for a profile, or `None` when this build or environment never reports: no
/// built-in destination, a dev build, or `CATCH_TELEMETRY=0`.
pub fn open(
    data_dir: &Path,
    host: &HostEnv,
    channel: BuildChannel,
    config: Option<Config>,
    app_version: &str,
) -> Option<Telemetry> {
    if channel == BuildChannel::Dev || host.var("CATCH_TELEMETRY") == Some("0") {
        return None;
    }
    let config = config?;
    Some(Telemetry::new(data_dir, config, Common::of_this_process(app_version, channel), now))
}

impl Telemetry {
    fn new(data_dir: &Path, config: Config, common: Common, clock: fn() -> Millis) -> Self {
        let dir = data_dir.join("telemetry");
        let identities = Identities::new(&dir);
        let mut outbox = Outbox::new(&dir);
        // Withdraw both identifiers and unsent records for disabled streams (ADR-0009 §3).
        if let Ok(switches) = identities.switches() {
            for kind in Kind::ALL {
                if !switches.get(kind) {
                    let _ = outbox.clear(kind);
                    let _ = identities.forget(kind);
                }
            }
        }
        Self {
            inner: Arc::new(Inner {
                config,
                common,
                identities,
                outbox: Mutex::new(outbox),
                sending: [Mutex::new(()), Mutex::new(())],
                ui_language: Mutex::new(None),
                turns: Mutex::new(HashMap::new()),
                clock,
            }),
        }
    }

    /// Queues a runtime-log error code (docs/RUNTIME-LOGGING.md) and its closed details as a
    /// PostHog exception. Errors group by code and details, a panic by its file but not its line,
    /// which moves with unrelated edits. Safe from the panic hook (see [`Self::record`]).
    pub fn record_error(&self, code: &'static str, details: &[(&'static str, &str)]) {
        let mut fingerprint = code.to_owned();
        for (key, value) in details {
            let value = if *key == "panic_at" {
                value.rsplit_once(':').map_or(*value, |(file, _)| file)
            } else {
                value
            };
            fingerprint.push_str(&format!(" {key}={value}"));
        }
        let mut properties = json!({
            "code": code,
            "$exception_list": [{
                "type": code,
                "value": fingerprint,
                "mechanism": { "handled": true, "synthetic": true },
            }],
            "$exception_fingerprint": fingerprint,
        });
        if let Value::Object(map) = &mut properties {
            for (key, value) in details {
                map.insert((*key).to_owned(), json!(value));
            }
        }
        self.record(Kind::Error, "$exception", properties);
    }

    fn record(&self, kind: Kind, event: &'static str, properties: Value) {
        if !self.inner.identities.enabled(kind) {
            return;
        }
        let Value::Object(properties) = properties else { return };
        let at = (self.inner.clock)().div_euclid(1_000);
        let mut common = self.inner.common.clone();
        common.ui_language = self.inner.ui_language.try_lock().ok().and_then(|language| language.clone());
        let record = outbox::Record::new(event, properties, &common, at);
        // The uploader holds the outbox only for a file read or rewrite, so a short wait gets it.
        // The wait is bounded because the panic hook records too, possibly on a thread that
        // already holds it: that report is dropped rather than deadlocking the panic.
        for _ in 0..RECORD_ATTEMPTS {
            match self.inner.outbox.try_lock() {
                Ok(mut outbox) => {
                    // Again under the lock: the user may have turned the stream off while this
                    // waited, and `set` changes the switch while it holds the outbox.
                    if self.inner.identities.enabled(kind) {
                        let _ = outbox.append(kind, &record);
                    }
                    return;
                }
                Err(std::sync::TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(2)),
                Err(std::sync::TryLockError::Poisoned(_)) => return,
            }
        }
    }

    /// Records `app_opened`, and how an in-app update started before this launch ended: installed
    /// when this launch runs another version, failed when it does not. An update ends in its
    /// installer, which may exit Catch before Catch could report it (on Windows it always does).
    pub fn launched(&self) {
        self.record_usage(&Usage::AppOpened);
        if let Some(from) = self.inner.identities.take_update() {
            let installed = from != self.inner.common.app_version;
            self.record_usage(&Usage::UpdateInstalled { installed });
        }
    }

    /// Notes that an in-app update is about to install, so that its outcome is counted: here when
    /// the install fails, or else at the next launch.
    pub fn update_starting(&self) {
        let _ = self.inner.identities.start_update(&self.inner.common.app_version);
    }

    /// Records that the in-app update the UI started failed to install.
    pub fn update_failed(&self) {
        let _ = self.inner.identities.take_update();
        self.record_usage(&Usage::UpdateInstalled { installed: false });
    }

    /// Queues a usage event of docs/TELEMETRY.md.
    pub fn record_usage(&self, usage: &Usage) {
        self.record(Kind::Usage, usage.name(), Value::Object(usage.properties()));
    }

    /// The language the UI shows, recorded with every later event.
    pub fn set_ui_language(&self, language: Language) {
        let language = match language {
            Language::Zh => "zh",
            Language::En => "en",
        };
        if let Ok(mut current) = self.inner.ui_language.lock() {
            *current = Some(language.to_owned());
        }
    }

    pub fn turn_started(&self, agent: &str, session_id: &str, at: Millis) {
        if let Ok(mut turns) = self.inner.turns.lock() {
            turns.insert((agent.to_owned(), session_id.to_owned()), at);
        }
    }

    /// The `native_chat_turn_finished` event of a turn that ended, for the caller to record. A turn
    /// whose start this launch did not see, such as one found unfinished after a quit, counts no
    /// duration. It writes nothing: the chat calls it under its state lock.
    #[must_use]
    pub fn finish_turn(&self, agent: &str, session_id: &str, at: Millis, end: &ChatRunEnd) -> Usage {
        let started = self
            .inner
            .turns
            .lock()
            .ok()
            .and_then(|mut turns| turns.remove(&(agent.to_owned(), session_id.to_owned())));
        let duration_ms = started.map(|started| u64::try_from(at - started).unwrap_or(0));
        Usage::NativeChatTurnFinished {
            agent: agent.to_owned(),
            outcome: TurnOutcome::from(end),
            duration_ms,
        }
    }

    /// The switches and the diagnostics identifier settings shows: the one reports go out under.
    pub fn settings(&self) -> std::io::Result<TelemetrySettings> {
        let (switches, diagnostic_id) = self.inner.identities.shown()?;
        Ok(TelemetrySettings {
            diagnostics: switches.diagnostics,
            usage: switches.usage,
            diagnostic_id: diagnostic_id.map(|id| id.chars().take(8).collect()),
        })
    }

    /// Turns a stream on or off. Off deletes its unsent records and its identifier at once.
    pub fn set(&self, stream: TelemetryStream, on: bool) -> std::io::Result<TelemetrySettings> {
        let kind = match stream {
            TelemetryStream::Diagnostics => Kind::Error,
            TelemetryStream::Usage => Kind::Usage,
        };
        // Waits for an upload already under way, so nothing withdrawn is sent after this returns.
        let sending = self.inner.sending[kind.index()].lock().map_err(|_| unavailable())?;
        let mut outbox = self.inner.outbox.lock().map_err(|_| unavailable())?;
        // Retry any failed startup cleanup before opting in. Repeating an existing
        // opt-in keeps its queued records and identifier.
        self.inner.identities.store(kind, on, || outbox.clear(kind))?;
        drop((outbox, sending));
        self.settings()
    }

    /// Starts one upload thread per stream for the life of the process, the second half an
    /// interval after the first. Each then waits after its own uploads, so the offset holds only
    /// at the start.
    pub fn start(&self, post: impl Post + 'static) {
        let post: Arc<dyn Post> = Arc::new(post);
        for (index, kind) in Kind::ALL.into_iter().enumerate() {
            let telemetry = self.clone();
            let post = post.clone();
            let offset = upload::INTERVAL / 2 * u32::try_from(index).unwrap_or(0);
            let _ = std::thread::Builder::new()
                .name(format!("telemetry-{}", kind.name()))
                .spawn(move || telemetry.upload_forever(kind, post.as_ref(), offset));
        }
    }

    fn upload_forever(&self, kind: Kind, post: &dyn Post, offset: Duration) {
        std::thread::sleep(offset);
        let mut pacing = upload::Pacing::default();
        loop {
            std::thread::sleep(pacing.wait());
            pacing = self.upload_once(kind, post, pacing);
        }
    }
}

fn unavailable() -> std::io::Error {
    std::io::Error::other("telemetry is unavailable")
}

fn properties_of(record: &outbox::Record) -> Map<String, Value> {
    let mut properties = record.properties.clone();
    if let Ok(Value::Object(common)) = serde_json::to_value(&record.common) {
        properties.extend(common);
    }
    properties.insert("catch_app".into(), json!("catch-v1"));
    properties.insert("$geoip_disable".into(), json!(true));
    properties.insert("$process_person_profile".into(), json!(false));
    properties
}

fn now() -> Millis {
    catch_domain::clock::now()
}

#[cfg(test)]
mod tests;
