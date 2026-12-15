//! Sends a stream's outbox to PostHog's `/batch/` endpoint, one batch per tick, and decides from
//! the answer what happens to it (docs/TELEMETRY.md, "From the app to PostHog").

use std::time::Duration;

use serde_json::{Value, json};

use crate::outbox::Record;
use crate::{Kind, Telemetry, properties_of};

pub(crate) const INTERVAL: Duration = Duration::from_secs(30);
const MAX_BACKOFF: Duration = Duration::from_secs(3_600);
const MAX_RECORDS: usize = 50;
const MAX_BODY_BYTES: usize = 64 * 1_024;

/// One HTTP POST of a JSON body, answering the status code or why no answer came.
pub trait Post: Send + Sync {
    fn post(&self, url: &str, body: &[u8]) -> Result<u16, String>;
}

/// The production client: the system's TLS, as the updater uses, and its proxy settings.
pub struct Ureq {
    agent: ureq::Agent,
}

impl Ureq {
    pub fn new() -> Result<Self, String> {
        Self::build(true)
    }

    /// Tests reach a local server directly; ureq would send even loopback through a configured proxy.
    pub(crate) fn build(proxy_from_env: bool) -> Result<Self, String> {
        let tls = native_tls::TlsConnector::new().map_err(|err| err.to_string())?;
        let agent = ureq::AgentBuilder::new()
            .tls_connector(std::sync::Arc::new(tls))
            .try_proxy_from_env(proxy_from_env)
            .timeout(Duration::from_secs(20))
            .build();
        Ok(Self { agent })
    }
}

impl Post for Ureq {
    fn post(&self, url: &str, body: &[u8]) -> Result<u16, String> {
        match self.agent.post(url).set("Content-Type", "application/json").send_bytes(body) {
            Ok(response) => Ok(response.status()),
            Err(ureq::Error::Status(status, _)) => Ok(status),
            Err(err) => Err(err.kind().to_string()),
        }
    }
}

/// How long to wait before the next tick and how many records the next batch may hold.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Pacing {
    pub(crate) delay: Duration,
    pub(crate) limit: usize,
}

impl Default for Pacing {
    fn default() -> Self {
        Self { delay: INTERVAL, limit: MAX_RECORDS }
    }
}

impl Pacing {
    pub(crate) fn wait(self) -> Duration {
        self.delay
    }

    fn backed_off(self) -> Self {
        Self { delay: (self.delay * 2).min(MAX_BACKOFF), ..self }
    }
}

impl Telemetry {
    /// Sends at most one batch of `kind` and returns the pacing for the next tick.
    pub(crate) fn upload_once(&self, kind: Kind, post: &dyn Post, pacing: Pacing) -> Pacing {
        let inner = &self.inner;
        let now = (inner.clock)().div_euclid(1_000);
        let Ok(_sending) = inner.sending[kind.index()].lock() else { return pacing };
        if !inner.identities.enabled(kind) {
            return Pacing::default();
        }
        let Ok(outbox) = inner.outbox.lock() else { return pacing };
        let batch = batch(outbox.read(kind, now), pacing.limit);
        drop(outbox);
        if batch.is_empty() {
            return Pacing::default();
        }
        // Only now: a stream that has recorded nothing gets no identifier either. Still on, as
        // turning it off waits for `sending`.
        let Some(distinct_id) = inner.identities.id_if_enabled(kind) else { return pacing.backed_off() };
        let body = body(&inner.config.token, &distinct_id, &batch);
        let uuids: Vec<_> = batch.iter().map(|record| record.uuid.clone()).collect();
        let url = format!("{}/batch/", inner.config.host);
        let drop_batch = || {
            if let Ok(mut outbox) = inner.outbox.lock() {
                let _ = outbox.remove(kind, &uuids, now);
            }
        };
        match post.post(&url, &body) {
            // A 400 can only come from a broken client; retrying would send the same bytes.
            Ok(200 | 400) => {
                drop_batch();
                Pacing::default()
            }
            Ok(413) if batch.len() == 1 => {
                drop_batch();
                Pacing::default()
            }
            Ok(413) => Pacing { limit: (batch.len() / 2).max(1), ..pacing },
            _ => pacing.backed_off(),
        }
    }
}

/// The oldest records that share the first one's recorded common properties, so each batch keeps
/// the version and language its events happened under, within the record and size limits.
pub(crate) fn batch(records: Vec<Record>, limit: usize) -> Vec<Record> {
    let Some(first) = records.first() else { return Vec::new() };
    let common = first.common.clone();
    let mut bytes = 0;
    records
        .into_iter()
        .filter(|record| record.common == common)
        .take(limit)
        .enumerate()
        .take_while(|(index, record)| {
            // Properties grow by the common ones on the wire, hence half the body for the records.
            bytes += serde_json::to_vec(record).map_or(MAX_BODY_BYTES, |text| text.len());
            *index == 0 || bytes <= MAX_BODY_BYTES / 2
        })
        .map(|(_, record)| record)
        .collect()
}

pub(crate) fn body(token: &str, distinct_id: &str, batch: &[Record]) -> Vec<u8> {
    let events: Vec<Value> = batch
        .iter()
        .map(|record| {
            json!({
                "event": record.event,
                "distinct_id": distinct_id,
                "uuid": record.uuid,
                "timestamp": timestamp(record.at),
                "properties": properties_of(record),
            })
        })
        .collect();
    serde_json::to_vec(&json!({ "api_key": token, "batch": events })).unwrap_or_default()
}

fn timestamp(at: i64) -> String {
    let format = time::macros::format_description!("[year]-[month]-[day]T[hour]:[minute]:[second]Z");
    time::OffsetDateTime::from_unix_timestamp(at)
        .ok()
        .and_then(|at| at.format(&format).ok())
        .unwrap_or_default()
}
