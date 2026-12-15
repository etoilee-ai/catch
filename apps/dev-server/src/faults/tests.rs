use std::path::Path;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::server::Server;
use crate::{fixture, reads};

fn server() -> (tempfile::TempDir, Server) {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/engine-preview/agent-home.json");
    let data = tempfile::tempdir().unwrap();
    let server = Server::start(fixture::Fixture::read(&path).unwrap(), data.path().join("server")).unwrap();
    (data, server)
}

fn faults(request: Value) -> super::Request {
    serde_json::from_value(request).unwrap()
}

fn codex_unreadable(server: &Server) -> Vec<Value> {
    let health = reads::answer(&server.engine(), "sourceHealth", &json!({})).unwrap();
    let codex = health.as_array().unwrap().iter().find(|source| source["agent"] == "codex").unwrap();
    codex["unreadable"].as_array().unwrap().clone()
}

fn shutdown(server: &Server) {
    server.engine().writer.request_shutdown().wait(Instant::now() + crate::server::SHUTDOWN_WAIT).unwrap();
}

#[test]
fn an_isolated_record_quarantines_only_its_file_until_cleared_and_rescanned() {
    let (_data, server) = server();
    assert_eq!(codex_unreadable(&server), Vec::<Value>::new());
    let session = "01a1f812-8d57-7393-87df-7cfc4fefbfb3";
    server.set_faults(faults(json!({ "isolate": [session] }))).unwrap();
    server.reset(crate::server::Start::Entered).unwrap();
    let unreadable = codex_unreadable(&server);
    assert_eq!(unreadable.len(), 1, "{unreadable:?}");
    assert!(unreadable[0]["path"].as_str().unwrap().contains(session), "{unreadable:?}");
    assert_eq!(unreadable[0]["problem"], json!({ "code": "isolated", "reason": "parser_panic" }));

    server.set_faults(faults(json!({}))).unwrap();
    crate::writes::answer(&server.engine(), "rescanSources", &json!({})).unwrap().unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while !codex_unreadable(&server).is_empty() {
        assert!(Instant::now() < deadline, "the repaired file is read again");
        std::thread::sleep(Duration::from_millis(20));
    }
    shutdown(&server);
}

#[cfg(unix)]
#[test]
fn an_unreadable_directory_is_refused_by_the_system_until_cleared() {
    let (_data, server) = server();
    let sessions = server.engine().host.home.join(".codex/sessions");
    match server.set_faults(faults(json!({ "unreadable": [".codex/sessions"] }))) {
        // Root reads it anyway, so there is nothing to show.
        Err(err) if err.contains("stays readable") => return shutdown(&server),
        result => result.unwrap(),
    }
    server.reset(crate::server::Start::Entered).unwrap();
    let unreadable = codex_unreadable(&server);
    assert_eq!(unreadable.len(), 1, "{unreadable:?}");
    assert_eq!(unreadable[0]["permission_denied"], true, "{unreadable:?}");
    // The reset made the fault again in the new home, and clearing it lets the home go.
    assert!(std::fs::read_dir(&sessions).is_err());
    server.set_faults(faults(json!({}))).unwrap();
    assert!(std::fs::read_dir(&sessions).is_ok());
    assert!(server.set_faults(faults(json!({ "unreadable": ["../outside"] }))).is_err());
    // A request that failed is tried again, not taken as already made.
    for _ in 0..2 {
        let missing = server.set_faults(faults(json!({ "unreadable": [".codex/sessions", "missing"] })));
        assert!(missing.is_err());
        assert!(std::fs::read_dir(&sessions).is_ok());
    }
    shutdown(&server);
}

#[test]
fn a_refused_request_keeps_the_faults_and_one_the_system_does_not_take_clears_them() {
    let state = super::Faults::default();
    let home = tempfile::tempdir().unwrap();
    let blocked = || state.request.lock().unwrap().sync.is_some();
    assert_eq!(state.set(faults(json!({ "sync": "blocked" })), None), (true, Ok(())));
    // Refused before anything is made: nothing changed, nothing to announce.
    let outside = state.set(faults(json!({ "unreadable": ["../outside"] })), Some(home.path()));
    assert!(!outside.0 && outside.1.is_err());
    let no_home = state.set(faults(json!({ "unreadable": ["work"] })), None);
    assert!(!no_home.0 && no_home.1.is_err());
    assert!(blocked());
    // Made and failed: the faults before it are gone, which is a change.
    for cleared in [true, false] {
        let missing = state.set(faults(json!({ "unreadable": ["missing"] })), Some(home.path()));
        assert!(missing.0 == cleared && missing.1.is_err());
        assert!(!blocked());
    }
}

#[test]
fn the_archive_reads_are_methods_the_server_reads() {
    for method in super::ARCHIVE_READS {
        assert!(reads::METHODS.iter().any(|read| read.name == *method), "{method}");
    }
}

#[test]
fn a_named_failure_is_reported_in_the_engine_types_instead_of_the_writer_state() {
    let (_data, server) = server();
    let engine = server.engine();
    assert_eq!(server.faults().answer(&engine, "syncState"), None);
    server.set_faults(faults(json!({ "sync": "repair", "watch": "path" }))).unwrap();
    let state = server.faults().answer(&engine, "syncState").unwrap()["ok"].clone();
    assert_eq!(state["state"], "failed");
    assert_eq!(state["reason"]["reason"]["code"], "damaged");
    assert_eq!(state["recovery"]["dropped"].as_array().unwrap().len(), 1, "{state}");
    let watch = server.faults().answer(&engine, "watchProblem").unwrap();
    assert_eq!(watch["ok"]["code"], "path");
    // The archive's reads fail with the store's reason, which the UI matches to the sync's.
    let read = server.faults().answer(&engine, "listProjects").unwrap();
    assert_eq!(read["error"]["reason"], state["reason"]["reason"]);
    assert_eq!(server.faults().answer(&engine, "homeDir"), None);
    assert!(serde_json::from_value::<super::Request>(json!({ "sync": "anything" })).is_err());
    shutdown(&server);
}

#[test]
fn a_held_writer_keeps_the_engine_waiting_on_what_was_synced_until_cleared() {
    let (_data, server) = server();
    server.set_faults(faults(json!({ "writer": "held" }))).unwrap();
    server.reset(crate::server::Start::Entered).unwrap();
    let engine = server.engine();
    let deadline = Instant::now() + Duration::from_secs(10);
    while engine.writer.state() != catch_domain::SyncState::WaitingForWriter {
        assert!(Instant::now() < deadline, "the engine waits for the other writer");
        std::thread::sleep(Duration::from_millis(20));
    }
    // What the store held before the other writer took it still reads.
    let projects = reads::answer(&engine, "listProjects", &json!({})).unwrap();
    assert!(!projects.as_array().unwrap().is_empty(), "{projects}");
    server.set_faults(faults(json!({}))).unwrap();
    while !reads::synced(&engine) {
        assert!(Instant::now() < deadline, "the engine syncs once the other writer lets go");
        std::thread::sleep(Duration::from_millis(20));
    }
    shutdown(&server);
}

#[test]
fn a_reindex_reports_parsing_the_archive_again_over_its_own_files() {
    let (_data, server) = server();
    let engine = server.engine();
    server.set_faults(faults(json!({ "reindex": "running" }))).unwrap();
    let state = server.faults().answer(&engine, "syncState").unwrap()["ok"].clone();
    assert_eq!(state["state"], "reindexing");
    let counts = catch_store::Reader::open(&engine.data_dir).unwrap().source_counts().unwrap();
    let files: u32 = counts.iter().map(|counted| counted.files).sum();
    assert_eq!(state["total"], files, "{state}");
    assert!(state["done"].as_u64().unwrap() < u64::from(files), "{state}");
    // Only the state says the archive is parsed again; what it holds reads as synced.
    assert_eq!(server.faults().answer(&engine, "listProjects"), None);
    // A failed store says more than a reindex.
    server.set_faults(faults(json!({ "reindex": "running", "sync": "blocked" }))).unwrap();
    assert_eq!(server.faults().answer(&engine, "syncState").unwrap()["ok"]["state"], "failed");
    shutdown(&server);
}
