use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::Path;
use std::sync::Mutex;

use catch_domain::{BuildChannel, HostEnv, Millis};
use serde_json::{Value, json};

use super::outbox::{KEEP_SECONDS, Record};
use super::upload::{Pacing, batch};
use super::*;
use catch_domain::{TelemetrySettings, TelemetryStream};

const NOW: Millis = 1_764_000_000_123;

fn at_now() -> Millis {
    NOW
}

fn config() -> Config {
    Config { token: "phc_test".into(), host: "https://t.example".into() }
}

fn common(version: &str) -> Common {
    Common {
        app_version: version.into(),
        channel: "stable".into(),
        os: "macos".into(),
        os_major: Some(15),
        arch: "aarch64".into(),
        ui_language: None,
    }
}

fn telemetry(dir: &Path) -> Telemetry {
    Telemetry::new(dir, config(), common("0.4.0"), at_now)
}

/// Usage statistics stay off until the user turns them on (ADR-0009 §3).
fn reporting(dir: &Path) -> Telemetry {
    let t = telemetry(dir);
    t.inner.identities.store(Kind::Error, true, || Ok(())).unwrap();
    t
}

fn with_usage(telemetry: Telemetry) -> Telemetry {
    telemetry.inner.identities.store(Kind::Usage, true, || Ok(())).unwrap();
    telemetry
}

/// Answers each request with the next status and keeps what was sent.
struct Recorder {
    answers: Mutex<Vec<Result<u16, String>>>,
    sent: Mutex<Vec<(String, Value)>>,
}

impl Recorder {
    fn answering(answers: Vec<Result<u16, String>>) -> Self {
        Self { answers: Mutex::new(answers), sent: Mutex::new(Vec::new()) }
    }

    fn sent(&self) -> Vec<(String, Value)> {
        self.sent.lock().unwrap().clone()
    }
}

impl Post for Recorder {
    fn post(&self, url: &str, body: &[u8]) -> Result<u16, String> {
        self.sent.lock().unwrap().push((url.to_owned(), serde_json::from_slice(body).unwrap()));
        let mut answers = self.answers.lock().unwrap();
        if answers.is_empty() { Ok(200) } else { answers.remove(0) }
    }
}

fn pending(telemetry: &Telemetry, kind: Kind) -> usize {
    telemetry.inner.outbox.lock().unwrap().read(kind, NOW / 1_000).len()
}

#[test]
fn builds_without_a_destination_dev_builds_and_the_opt_out_never_report() {
    let dir = tempfile::tempdir().unwrap();
    let host = HostEnv { home: dir.path().to_owned(), vars: Default::default() };
    let open = |channel, config: Option<Config>, host: &HostEnv| {
        open(dir.path(), host, channel, config, "0.4.0").is_some()
    };
    assert!(open(BuildChannel::Stable, Some(config()), &host));
    assert!(!open(BuildChannel::Stable, None, &host));
    assert!(!open(BuildChannel::Dev, Some(config()), &host));
    let opted_out = HostEnv { vars: [("CATCH_TELEMETRY".into(), "0".into())].into(), ..host.clone() };
    assert!(!open(BuildChannel::Stable, Some(config()), &opted_out));
}

#[test]
fn an_error_reaches_posthog_as_an_exception_without_any_usage_identifier() {
    let dir = tempfile::tempdir().unwrap();
    let telemetry = reporting(dir.path());
    telemetry.record_error("sync.failed", &[]);
    let recorder = Recorder::answering(vec![]);
    assert_eq!(telemetry.upload_once(Kind::Error, &recorder, Pacing::default()), Pacing::default());

    let sent = recorder.sent();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].0, "https://t.example/batch/");
    let body = &sent[0].1;
    assert_eq!(body["api_key"], "phc_test");
    let event = &body["batch"][0];
    let install_id = std::fs::read_to_string(dir.path().join("telemetry/install_id")).unwrap();
    assert_eq!(event["distinct_id"], json!(install_id));
    assert!(!dir.path().join("telemetry/anon_id").exists(), "an error report creates no usage identifier");
    assert_eq!(event["event"], "$exception");
    assert_eq!(event["timestamp"], "2025-11-24T16:00:00Z");
    let properties = &event["properties"];
    assert_eq!(properties["$exception_list"][0]["type"], "sync.failed");
    assert_eq!(properties["$exception_fingerprint"], "sync.failed");
    assert_eq!(properties["app_version"], "0.4.0");
    assert_eq!(properties["os_major"], 15);
    assert_eq!(properties["catch_app"], "catch-v1");
    assert_eq!(properties["$geoip_disable"], true);
    assert_eq!(properties["$process_person_profile"], false);
    assert_eq!(pending(&telemetry, Kind::Error), 0, "an accepted batch leaves the outbox");
    drop(telemetry);
    dir.close().unwrap();
}

#[test]
fn identifiers_survive_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let first = reporting(dir.path()).inner.identities.id_if_enabled(Kind::Error).unwrap();
    let again = telemetry(dir.path()).inner.identities.id_if_enabled(Kind::Error).unwrap();
    assert_eq!(first, again);
    assert_ne!(Some(first), with_usage(telemetry(dir.path())).inner.identities.id_if_enabled(Kind::Usage));
}

#[test]
fn a_switched_off_stream_records_nothing() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("telemetry")).unwrap();
    std::fs::write(dir.path().join("telemetry/switches.json"), r#"{"diagnostics":false}"#).unwrap();
    let telemetry = telemetry(dir.path());
    telemetry.record_error("sync.failed", &[]);
    assert_eq!(pending(&telemetry, Kind::Error), 0);
    assert!(!telemetry.inner.identities.enabled(Kind::Usage), "the other switch keeps its default");
}

#[test]
fn both_streams_require_opt_in() {
    let dir = tempfile::tempdir().unwrap();
    let telemetry = telemetry(dir.path());
    let settings = telemetry.settings().unwrap();
    assert!(!settings.diagnostics);
    assert_eq!(settings.diagnostic_id, None);
    telemetry.record_error("sync.failed", &[]);
    assert_eq!(pending(&telemetry, Kind::Error), 0);
    assert!(!settings.usage);
    telemetry.launched();
    assert_eq!(pending(&telemetry, Kind::Usage), 0);
    assert!(!dir.path().join("telemetry/anon_id").exists());
    let telemetry = with_usage(telemetry);
    telemetry.launched();
    assert_eq!(pending(&telemetry, Kind::Usage), 1);
}

#[test]
fn unreadable_preferences_withdraw_both_streams() {
    let dir = tempfile::tempdir().unwrap();
    let before = with_usage(reporting(dir.path()));
    before.launched();
    before.record_error("sync.failed", &[]);
    for kind in Kind::ALL {
        assert!(before.inner.identities.id_if_enabled(kind).is_some());
    }
    drop(before);
    std::fs::write(dir.path().join("telemetry/switches.json"), b"{").unwrap();
    let after = telemetry(dir.path());
    for kind in Kind::ALL {
        assert_eq!(pending(&after, kind), 0);
    }
    for name in ["anon_id", "install_id"] {
        assert!(!dir.path().join("telemetry").join(name).exists());
    }
}

#[test]
fn failures_keep_the_batch_and_back_off_to_an_hour() {
    let dir = tempfile::tempdir().unwrap();
    let telemetry = reporting(dir.path());
    telemetry.record_error("sync.failed", &[]);
    let recorder = Recorder::answering(vec![Err("network".into()), Ok(503), Ok(429)]);
    let mut pacing = Pacing::default();
    for expected in [60, 120, 240] {
        pacing = telemetry.upload_once(Kind::Error, &recorder, pacing);
        assert_eq!(pacing.delay.as_secs(), expected);
        assert_eq!(pending(&telemetry, Kind::Error), 1);
    }
    let long = Pacing { delay: std::time::Duration::from_secs(3_000), ..pacing };
    let recorder = Recorder::answering(vec![Ok(500)]);
    assert_eq!(telemetry.upload_once(Kind::Error, &recorder, long).delay.as_secs(), 3_600);
    assert_eq!(telemetry.upload_once(Kind::Error, &Recorder::answering(vec![]), long), Pacing::default());
    assert_eq!(pending(&telemetry, Kind::Error), 0);
}

#[test]
fn a_rejected_batch_is_dropped_and_a_too_large_one_is_halved() {
    let dir = tempfile::tempdir().unwrap();
    let telemetry = reporting(dir.path());
    for _ in 0..4 {
        telemetry.record_error("sync.failed", &[]);
    }
    let halved = telemetry.upload_once(Kind::Error, &Recorder::answering(vec![Ok(413)]), Pacing::default());
    assert_eq!(halved.limit, 2);
    assert_eq!(pending(&telemetry, Kind::Error), 4);
    let recorder = Recorder::answering(vec![Ok(400)]);
    telemetry.upload_once(Kind::Error, &recorder, halved);
    assert_eq!(recorder.sent()[0].1["batch"].as_array().unwrap().len(), 2);
    assert_eq!(pending(&telemetry, Kind::Error), 2, "a 400 drops only the batch it answered");
}

#[test]
fn a_batch_keeps_the_version_its_events_happened_under() {
    let at = NOW / 1_000;
    let older = Record::new("$exception", Default::default(), &common("0.4.0"), at);
    let newer = Record::new("$exception", Default::default(), &common("0.5.0"), at);
    let records = vec![older.clone(), newer.clone(), older.clone()];
    let first = batch(records, 50);
    assert_eq!(first.len(), 2);
    assert!(first.iter().all(|record| record.common.app_version == "0.4.0"));
}

#[test]
fn old_records_expire_and_a_full_outbox_keeps_the_newest() {
    let dir = tempfile::tempdir().unwrap();
    let mut outbox = outbox::Outbox::new(&dir.path().join("telemetry"));
    let at = NOW / 1_000;
    let stale = Record::new("$exception", Default::default(), &common("0.4.0"), at - KEEP_SECONDS - 1);
    outbox.append(Kind::Error, &stale).unwrap();
    assert!(outbox.read(Kind::Error, at).is_empty());

    let padding: serde_json::Map<String, Value> =
        [("pad".to_owned(), json!("x".repeat(10_000)))].into_iter().collect();
    let mut last = None;
    for index in 0..400 {
        let record = Record::new("$exception", padding.clone(), &common("0.4.0"), at + index);
        outbox.append(Kind::Error, &record).unwrap();
        last = Some(record.uuid);
    }
    let size = std::fs::metadata(dir.path().join("telemetry/error.jsonl")).unwrap().len();
    assert!(size <= 5 * 1_048_576 / 2, "the file stays within its share of 5 MiB");
    let kept = outbox.read(Kind::Error, at + 400);
    assert_eq!(kept.last().map(|record| &record.uuid), last.as_ref());
    assert!(kept.len() < 400);
}

#[test]
fn a_torn_line_does_not_stop_the_rest() {
    let dir = tempfile::tempdir().unwrap();
    let telemetry = reporting(dir.path());
    telemetry.record_error("sync.failed", &[]);
    let path = dir.path().join("telemetry/error.jsonl");
    let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
    file.write_all(b"{\"uuid\":\"torn").unwrap();
    assert_eq!(pending(&telemetry, Kind::Error), 1);
    telemetry.record_error("sync.failed", &[]);
    assert_eq!(pending(&telemetry, Kind::Error), 2, "the next record does not join the torn line");
}

#[test]
fn the_http_client_reports_the_status_posthog_answers() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let server = std::thread::spawn(move || {
        for status in ["200 OK", "503 Service Unavailable"] {
            let (mut stream, _) = listener.accept().unwrap();
            read_request(&mut stream);
            let response = format!("HTTP/1.1 {status}\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{{}}");
            stream.write_all(response.as_bytes()).unwrap();
        }
    });
    let client = Ureq::build(false).unwrap();
    let url = format!("http://{address}/batch/");
    assert_eq!(client.post(&url, b"{}"), Ok(200));
    assert_eq!(client.post(&url, b"{}"), Ok(503));
    server.join().unwrap();
    assert!(client.post(&url, b"{}").is_err(), "no answer is an error, not a status");
}

/// Reads a whole request, body included: closing a socket with unread bytes resets the
/// connection on Windows, and the client would see no answer.
fn read_request(stream: &mut std::net::TcpStream) {
    let mut received = Vec::new();
    let mut buffer = [0u8; 1024];
    loop {
        let read = stream.read(&mut buffer).unwrap();
        received.extend_from_slice(&buffer[..read]);
        let text = String::from_utf8_lossy(&received);
        if let Some(end) = text.find("\r\n\r\n") {
            let length = text[..end]
                .lines()
                .find_map(|line| line.to_ascii_lowercase().strip_prefix("content-length:").map(str::to_owned))
                .and_then(|value| value.trim().parse::<usize>().ok())
                .unwrap_or(0);
            if received.len() >= end + 4 + length {
                return;
            }
        }
        if read == 0 {
            return;
        }
    }
}

#[test]
fn a_record_waits_out_an_upload_instead_of_being_lost() {
    let dir = tempfile::tempdir().unwrap();
    let telemetry = reporting(dir.path());
    let held = telemetry.inner.outbox.lock().unwrap();
    let recorder = telemetry.clone();
    let recording = std::thread::spawn(move || recorder.record_error("sync.failed", &[]));
    std::thread::sleep(std::time::Duration::from_millis(30));
    drop(held);
    recording.join().unwrap();
    assert_eq!(pending(&telemetry, Kind::Error), 1);
}

#[test]
fn turning_a_stream_off_withdraws_its_records_and_identifier_and_on_again_starts_anew() {
    let dir = tempfile::tempdir().unwrap();
    let telemetry = with_usage(reporting(dir.path()));
    let before = telemetry.settings().unwrap();
    assert!(before.diagnostics && before.usage);
    let first_id = before.diagnostic_id.clone().unwrap();
    assert_eq!(first_id.len(), 8);
    telemetry.record_error("sync.failed", &[]);

    let off = telemetry.set(TelemetryStream::Diagnostics, false).unwrap();
    assert_eq!(off, TelemetrySettings { diagnostics: false, usage: true, diagnostic_id: None });
    assert_eq!(pending(&telemetry, Kind::Error), 0, "unsent reports are deleted at once");
    assert!(!dir.path().join("telemetry/install_id").exists());
    telemetry.record_error("sync.failed", &[]);
    assert_eq!(pending(&telemetry, Kind::Error), 0);

    let on = telemetry.set(TelemetryStream::Diagnostics, true).unwrap();
    assert!(on.diagnostics);
    assert_ne!(on.diagnostic_id.unwrap(), first_id, "a new identifier, unlinked to the old one");
    assert!(telemetry.settings().unwrap().usage, "the other switch is untouched");
}

#[test]
fn details_travel_with_an_error_and_a_panic_groups_by_file_not_line() {
    let dir = tempfile::tempdir().unwrap();
    let telemetry = reporting(dir.path());
    telemetry.record_error("runtime.panic", &[("panic_at", "crates/engine/src/sync.rs:120")]);
    telemetry.record_error("store.open_failed", &[("cause", "sqlite_disk_full")]);
    let recorder = Recorder::answering(vec![]);
    telemetry.upload_once(Kind::Error, &recorder, Pacing::default());
    let batch = recorder.sent()[0].1["batch"].clone();
    let panic = &batch[0]["properties"];
    assert_eq!(panic["panic_at"], "crates/engine/src/sync.rs:120");
    assert_eq!(panic["$exception_fingerprint"], "runtime.panic panic_at=crates/engine/src/sync.rs");
    let store = &batch[1]["properties"];
    assert_eq!(store["cause"], "sqlite_disk_full");
    assert_eq!(store["$exception_fingerprint"], "store.open_failed cause=sqlite_disk_full");
}

#[test]
fn windows_11_is_told_from_windows_10_by_its_build() {
    assert_eq!(super::os_major("windows", 10, 19_045), 10);
    assert_eq!(super::os_major("windows", 10, 22_631), 11);
    assert_eq!(super::os_major("macos", 15, 0), 15);
}

#[test]
fn an_upload_tick_with_nothing_to_send_creates_no_identifier() {
    let dir = tempfile::tempdir().unwrap();
    let telemetry = with_usage(telemetry(dir.path()));
    let recorder = Recorder::answering(vec![]);
    assert_eq!(telemetry.upload_once(Kind::Usage, &recorder, Pacing::default()), Pacing::default());
    assert!(recorder.sent().is_empty());
    assert!(!dir.path().join("telemetry/anon_id").exists());
}

/// Holds a request open until the test releases it, telling the test when it started.
struct Gate {
    started: Mutex<std::sync::mpsc::Sender<()>>,
    release: Mutex<std::sync::mpsc::Receiver<()>>,
}

impl Post for Gate {
    fn post(&self, _: &str, _: &[u8]) -> Result<u16, String> {
        self.started.lock().unwrap().send(()).unwrap();
        self.release.lock().unwrap().recv().unwrap();
        Ok(200)
    }
}

#[test]
fn turning_a_stream_off_waits_out_a_request_under_way_and_nothing_is_sent_after() {
    use std::sync::mpsc::channel;
    use std::time::Duration;
    let dir = tempfile::tempdir().unwrap();
    let telemetry = reporting(dir.path());
    telemetry.record_error("sync.failed", &[]);
    let (started, on_start) = channel();
    let (release, on_release) = channel();
    let gate = Gate { started: Mutex::new(started), release: Mutex::new(on_release) };
    let uploader = {
        let telemetry = telemetry.clone();
        std::thread::spawn(move || telemetry.upload_once(Kind::Error, &gate, Pacing::default()))
    };
    on_start.recv().unwrap();
    let (done, on_done) = channel();
    let setter = {
        let telemetry = telemetry.clone();
        std::thread::spawn(move || {
            telemetry.set(TelemetryStream::Diagnostics, false).unwrap();
            done.send(()).unwrap();
        })
    };
    assert!(on_done.recv_timeout(Duration::from_millis(100)).is_err(), "turning off waits for the request");
    release.send(()).unwrap();
    on_done.recv_timeout(Duration::from_secs(5)).unwrap();
    uploader.join().unwrap();
    setter.join().unwrap();
    assert!(!dir.path().join("telemetry/install_id").exists(), "no identifier is recreated after");
    telemetry.record_error("sync.failed", &[]);
    let after = Recorder::answering(vec![]);
    telemetry.upload_once(Kind::Error, &after, Pacing::default());
    assert!(after.sent().is_empty());
}

#[test]
fn a_record_waiting_while_its_stream_is_turned_off_is_not_kept() {
    let dir = tempfile::tempdir().unwrap();
    let telemetry = reporting(dir.path());
    let held = telemetry.inner.outbox.lock().unwrap();
    let recorder = telemetry.clone();
    let recording = std::thread::spawn(move || recorder.record_error("sync.failed", &[]));
    std::thread::sleep(std::time::Duration::from_millis(30));
    // As `set` does while it holds the outbox.
    telemetry.inner.identities.store(Kind::Error, false, || Ok(())).unwrap();
    drop(held);
    recording.join().unwrap();
    assert_eq!(pending(&telemetry, Kind::Error), 0);
}

#[test]
fn settings_answer_during_an_upload_with_the_identifier_it_goes_out_under() {
    use std::sync::mpsc::channel;
    use std::time::Duration;
    let dir = tempfile::tempdir().unwrap();
    let telemetry = reporting(dir.path());
    telemetry.record_error("sync.failed", &[]);
    let (started, on_start) = channel();
    let (release, on_release) = channel();
    let gate = Gate { started: Mutex::new(started), release: Mutex::new(on_release) };
    let uploader = {
        let telemetry = telemetry.clone();
        std::thread::spawn(move || telemetry.upload_once(Kind::Error, &gate, Pacing::default()))
    };
    on_start.recv().unwrap();
    let (answered, on_answer) = channel();
    let reader = {
        let telemetry = telemetry.clone();
        std::thread::spawn(move || {
            answered.send(telemetry.settings().unwrap()).unwrap();
            answered.send(telemetry.set(TelemetryStream::Usage, false).unwrap()).unwrap();
        })
    };
    let shown = on_answer.recv_timeout(Duration::from_secs(5)).expect("settings wait for no request");
    let usage_off = on_answer
        .recv_timeout(Duration::from_secs(5))
        .expect("the usage switch waits for no diagnostics request");
    let install_id = std::fs::read_to_string(dir.path().join("telemetry/install_id")).unwrap();
    assert_eq!(shown.diagnostic_id.unwrap(), install_id[..8]);
    assert!(!usage_off.usage);
    release.send(()).unwrap();
    uploader.join().unwrap();
    reader.join().unwrap();
}

#[test]
fn a_withdrawal_that_fails_leaves_the_switch_on_and_a_retry_finishes_it() {
    let dir = tempfile::tempdir().unwrap();
    let telemetry = reporting(dir.path());
    let id = telemetry.settings().unwrap().diagnostic_id.unwrap();
    // The outbox cannot be deleted: a directory stands where its file would be.
    std::fs::create_dir_all(dir.path().join("telemetry/error.jsonl/blocked")).unwrap();
    assert!(telemetry.set(TelemetryStream::Diagnostics, false).is_err());
    let after = telemetry.settings().unwrap();
    assert!(after.diagnostics, "the switch reads as settings still show it");
    assert_eq!(after.diagnostic_id.as_deref(), Some(id.as_str()));

    std::fs::remove_dir_all(dir.path().join("telemetry/error.jsonl")).unwrap();
    let off = telemetry.set(TelemetryStream::Diagnostics, false).unwrap();
    assert!(!off.diagnostics);
    assert!(!dir.path().join("telemetry/install_id").exists());
}

mod opt_in;
mod usage;
