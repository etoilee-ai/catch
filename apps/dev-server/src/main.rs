//! `catch-dev-server --fixture <file> [--port <port>] [--now <rfc3339>]`: loads a fixture of
//! parsed conversations into a new store in a temporary directory, runs the engine's background
//! writer on it and answers the UI's reads over HTTP on 127.0.0.1, for `vite --mode engine` and the
//! browser tests that run on the real engine (ADR-0013). A fixture of recorded agent files is copied
//! into a home in that directory instead and synced by the registry's adapters; there live chat runs
//! on the real catch-chat against `catch-fake-acp-agent`, built beside this server. It reads no
//! agent files of the user's, starts no agent CLI and writes nothing outside the temporary
//! directory. `--now` starts the engine's clock at that time, for the design's screens.

use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use catch_domain::HostEnv;
use catch_engine::reads::ReadContext;
use catch_engine::search::Search;
use catch_engine::writer::BackgroundWriter;
use catch_source::SourceAdapter;

mod agent;
mod chats;
#[cfg(test)]
mod contract_tests;
mod controls;
#[cfg(test)]
mod design_tests;
mod events;
mod faults;
mod fixture;
mod http;
mod methods;
mod reads;
mod server;
mod skills;
mod terminal_command;
mod writes;

/// The engine over a new store under `root` holding `fixture`, its writer started.
#[cfg(test)]
fn open(fixture: &fixture::Fixture, root: &Path) -> Result<Arc<reads::Engine>, Box<dyn std::error::Error>> {
    open_with(fixture, root, Arc::default(), &Arc::default())
}

/// As [`open`], announcing what the writer changes to `events`. The store is `root/store`; an
/// agent home is copied to `root/home`, and the writer syncs it with the registry's adapters,
/// meeting `faults` from the first sync.
fn open_with(
    fixture: &fixture::Fixture,
    root: &Path,
    events: Arc<events::Events>,
    faults: &Arc<faults::Faults>,
) -> Result<Arc<reads::Engine>, Box<dyn std::error::Error>> {
    let data_dir = root.join("store");
    std::fs::create_dir(&data_dir)?;
    // Catch's Claude Code and Codex chats start the scripted agent instead of the adapters and
    // CLIs it bundles, and Claude Code's temporary directories are the server's own.
    let (home, vars) = if fixture.reads_agent_files() {
        let mut vars: std::collections::BTreeMap<_, _> = agent::install(root)?.into_iter().collect();
        vars.insert("CLAUDE_CODE_TMPDIR".into(), root.join("tmp").into_os_string());
        (root.join("home"), vars)
    } else {
        (PathBuf::from(&fixture.home), Default::default())
    };
    let host = HostEnv { home, vars };
    if fixture.reads_agent_files() {
        let scratchpads = fixture::temporary_directories(&fixture.temporary_images, &host, root)?;
        fixture.make_home(&host.home, &scratchpads)?;
        faults.apply(&host.home)?;
    }
    #[cfg(unix)]
    let host = if fixture.cli_maintenance { agent::maintenance::install(host)? } else { host };
    fixture::load(&data_dir, fixture, &host.home)?;
    Ok(start_on(fixture, root, data_dir, &host, events, faults))
}

/// The engine on the store in `data_dir` and the home `host` names, both made by [`open_with`] under
/// `root`, its writer started.
fn start_on(
    fixture: &fixture::Fixture,
    root: &Path,
    data_dir: PathBuf,
    host: &HostEnv,
    events: Arc<events::Events>,
    faults: &Arc<faults::Faults>,
) -> Arc<reads::Engine> {
    let host = catch_source::cli_host(host, &catch_registry::adapters(host));
    let adapters = catch_registry::adapters(&host);
    let instruction_files = catch_source::instruction_files(&adapters);
    let agents = adapters.iter().map(SourceAdapter::info).collect();
    // Parsed conversations name files that do not exist, so no adapter reads them.
    let agent_home = fixture.reads_agent_files().then(|| host.clone());
    let (writer, wakes) = BackgroundWriter::new(data_dir.clone(), host.clone(), Arc::new([]));
    let enable_library = fixture.markdown_library
        || (agent_home.is_some() && std::env::var_os("CATCH_PREVIEW_MARKDOWN").is_some());
    let writer = Arc::new(if enable_library { writer.with_default_markdown_library() } else { writer });
    let history: Arc<catch_engine::history::HistoryCache> = Arc::default();
    let reads = Arc::new(ReadContext::new(
        Arc::clone(&writer),
        host.clone(),
        Arc::new(Search::new(instruction_files.clone())),
        instruction_files.into(),
        Arc::clone(&history),
    ));
    let chats = fixture.reads_agent_files().then(|| live_chats(root, &host, &writer, &events, &history));
    let shown = Default::default();
    let own_home = fixture.reads_agent_files();
    let engine =
        Arc::new(reads::Engine { data_dir, writer, host, own_home, reads, events, agents, shown, chats });
    let faults = Arc::clone(faults);
    engine.writer.start(wakes, events::Forward { events: Arc::clone(&engine.events), agent_home, faults });
    engine
}

/// Live chats as the desktop starts them: each change is announced to the browsers, and each turn's
/// start and end goes to the writer for 要处理, which keeps what it took until it is written.
fn live_chats(
    root: &Path,
    host: &HostEnv,
    writer: &Arc<BackgroundWriter>,
    events: &Arc<events::Events>,
    history: &Arc<catch_engine::history::HistoryCache>,
) -> Arc<catch_chat::Chats> {
    let announce = Arc::clone(events);
    let recorder = Arc::clone(writer);
    let input_recorder = Arc::clone(writer);
    let chats = catch_chat::Chats::new(host.clone(), root.join("resources"), move || announce.publish_chat())
        .with_history_cache(Arc::clone(history))
        .with_runs(move |event| recorder.record_chat_run(event).is_ok())
        .with_input_receipts(move |receipt| {
            let _ = input_recorder.record_input_receipt(receipt);
        });
    Arc::new(chats)
}

/// `at`, an RFC 3339 time such as `2026-11-17T16:38:00+08:00`, in milliseconds since 1970.
pub(crate) fn moment(at: &str) -> Result<catch_domain::Millis, Box<dyn std::error::Error>> {
    let at = time::OffsetDateTime::parse(at, &time::format_description::well_known::Rfc3339)?;
    Ok(i64::try_from(at.unix_timestamp_nanos() / 1_000_000)?)
}

// Do not serve readiness until the fixture syncs; Playwright observes a failed process immediately.
fn wait_for_sync(engine: &reads::Engine) -> Result<(), Box<dyn std::error::Error>> {
    let deadline = Instant::now() + Duration::from_secs(30);
    while !reads::synced(engine) {
        if let catch_domain::SyncState::Failed { reason, .. } = engine.writer.state() {
            return Err(format!("fixture sync failed: {reason:?}").into());
        }
        if Instant::now() >= deadline {
            return Err("fixture sync timed out".into());
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    Ok(())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut fixture_path = None;
    let mut port = 4180u16;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--fixture" => fixture_path = args.next().map(PathBuf::from),
            "--port" => port = args.next().ok_or("--port needs a value")?.parse()?,
            // The design's screens happen at one moment; the engine's clock starts there.
            "--now" => {
                catch_domain::clock::set_for_development(moment(&args.next().ok_or("--now needs a time")?)?);
            }
            other => return Err(format!("unknown argument {other}").into()),
        }
    }
    let fixture_path = fixture_path.ok_or("--fixture <file> is required")?;
    let fixture = fixture::Fixture::read(&fixture_path)?;

    // Own the port before replacing a store another process may still be using. The store is
    // named by the port the system gave, so `--port 0` cannot share one between two servers.
    let listener = TcpListener::bind(("127.0.0.1", port))?;
    let port = listener.local_addr()?.port();
    // One store (and agent home) per port, replaced on every start: the server runs until it is
    // killed, so it cannot remove them on the way out, and the next run clears what the last left.
    let data = std::env::temp_dir().join(format!("catch-dev-server-{port}"));
    let server = Arc::new(server::Server::start(fixture, data)?);
    eprintln!("catch-dev-server: {} on http://127.0.0.1:{port}", fixture_path.display());
    http::serve(&listener, &server)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn failed_initial_sync_aborts_startup() {
        let data = tempfile::tempdir().unwrap();
        let blocked = data.path().join("not-a-directory");
        std::fs::write(&blocked, "occupied").unwrap();
        let host = HostEnv { home: "/fixture".into(), vars: Default::default() };
        let (writer, wakes) = BackgroundWriter::new(blocked.clone(), host.clone(), Arc::new([]));
        let writer = Arc::new(writer);
        let reads = Arc::new(ReadContext::new(
            Arc::clone(&writer),
            host.clone(),
            Arc::new(Search::new(Vec::new())),
            Arc::new([]),
            Arc::default(),
        ));
        let engine = reads::Engine {
            data_dir: blocked,
            writer,
            host,
            own_home: false,
            reads,
            events: Arc::default(),
            agents: Vec::new(),
            chats: None,
            shown: Default::default(),
        };
        let forward =
            events::Forward { events: Arc::clone(&engine.events), agent_home: None, faults: Arc::default() };
        engine.writer.start(wakes, forward);
        let result = wait_for_sync(&engine).unwrap_err();
        assert!(result.to_string().starts_with("fixture sync failed:"), "{result}");
        engine.writer.request_shutdown();
    }

    #[test]
    fn answers_the_fixture_as_the_desktop_commands_do_once_synced() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/engine-preview/projects.json");
        let fixture: fixture::Fixture =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let data = tempfile::tempdir().unwrap();
        let engine = open(&fixture, data.path()).unwrap();
        wait_for_sync(&engine).unwrap();

        let projects = reads::answer(&engine, "listProjects", &json!({})).unwrap();
        let ids: Vec<_> = projects
            .as_array()
            .unwrap()
            .iter()
            .map(|project| project["id"].clone())
            .filter(|id| *id != json!(data.path().join("store").join("script-output")))
            .collect();
        assert_eq!(
            ids,
            [json!("/Users/preview/work/storefront"), json!("/Users/preview/work/billing"), json!("")]
        );
        // Words of a later prompt find the conversation, as the full-text index does.
        let found =
            reads::answer(&engine, "searchConversations", &json!({ "query": "\u{4f18}\u{60e0}\u{5238}" }))
                .unwrap();
        assert_eq!(found[0]["session"]["session_id"], json!("checkout-layout"));
        assert!(!found[0]["preview"]["highlights"].as_array().unwrap().is_empty());
        let files = reads::answer(&engine, "searchArtifacts", &json!({ "query": "checkout-two-columns.md" }))
            .unwrap();
        assert_eq!(files[0]["name"], "checkout-two-columns.md");
        assert_eq!(reads::answer(&engine, "firstRunDone", &json!({})).unwrap(), json!(true));
        assert_eq!(reads::answer(&engine, "homeDir", &json!({})).unwrap(), json!("/Users/preview"));
        // The billing prompt holds a test key; the copied context masks it wherever it shows.
        let billing = json!({ "projectId": "/Users/preview/work/billing", "language": "en" });
        let copied = reads::answer(&engine, "projectContext", &billing).unwrap();
        assert!(!copied["markdown"].as_str().unwrap().contains("sk-proj-"), "{copied}");
        assert_eq!(copied["masked"], json!(2));
        let turn = json!({ "agent": "claude-code", "sessionId": "invoice-export", "language": "en" });
        assert_eq!(reads::answer(&engine, "sessionContext", &turn).unwrap()["masked"], json!(1));

        let refused =
            serde_json::to_value(reads::answer(&engine, "setSourceDirectory", &json!({})).unwrap_err());
        assert_eq!(refused.unwrap()["kind"], json!("failed"), "the server takes only the edits it lists");
        engine.writer.request_shutdown();
    }

    #[test]
    fn an_edit_is_written_and_announced_with_its_receipt() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/engine-preview/projects.json");
        let fixture: fixture::Fixture =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let data = tempfile::tempdir().unwrap();
        let engine = open(&fixture, data.path()).unwrap();
        wait_for_sync(&engine).unwrap();
        let announcements = engine.events.subscribe();

        let billing = "/Users/preview/work/billing";
        let hide = json!({
            "projectId": billing,
            "changes": [{ "kind": "hidden", "value": true }],
            "editReceipt": "r1",
        });
        assert_eq!(writes::answer(&engine, "changeProject", &hide).unwrap().unwrap(), json!(null));
        // The writer may announce a change of its own first; the edit's comes with its receipt.
        let announced = loop {
            let data = announcements.recv_timeout(Duration::from_secs(10)).unwrap().data().unwrap();
            let data: serde_json::Value = serde_json::from_str(&data).unwrap();
            if data["receipts"] != json!([]) {
                break data;
            }
        };
        assert_eq!(announced["receipts"], json!(["r1"]));
        assert_eq!(announced["changes"]["edits"], json!(true));
        let hidden = reads::answer(&engine, "hiddenProjects", &json!({})).unwrap();
        assert_eq!(hidden[0]["id"], json!(billing));
        assert!(writes::answer(&engine, "listProjects", &json!({})).is_none(), "reads are not edits");
        engine.writer.request_shutdown();
    }

    #[test]
    fn edits_go_through_the_writer_and_a_reset_brings_the_fixture_back() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/engine-preview/projects.json");
        let fixture: fixture::Fixture =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let data = tempfile::tempdir().unwrap();
        let server = server::Server::start(fixture, data.path().join("store")).unwrap();
        let engine = server.engine();
        let (storefront, billing) = ("/Users/preview/work/storefront", "/Users/preview/work/billing");
        let edit = |method: &str, args| writes::answer(&engine, method, &args).unwrap().unwrap();
        let projects = |engine: &reads::Engine| {
            let listed = reads::answer(engine, "listProjects", &json!({})).unwrap();
            listed.as_array().unwrap().iter().map(|project| project["id"].clone()).collect::<Vec<_>>()
        };

        edit("mergeProject", json!({ "projectId": billing, "into": storefront, "editReceipt": "m" }));
        assert!(!projects(&engine).contains(&json!(billing)), "a merged project shows in its target");
        edit("unmergeProject", json!({ "projectId": billing, "editReceipt": "u" }));
        assert!(projects(&engine).contains(&json!(billing)));
        let place = json!({ "agent": "claude-code", "sessionId": "scratch", "projectId": billing, "editReceipt": "p" });
        edit("placeSession", place);
        let placed = reads::answer(&engine, "placedSessions", &json!({ "projectId": billing })).unwrap();
        assert_eq!(placed[0]["session_id"], json!("scratch"));
        let excluded = edit("excludeDir", json!({ "dir": storefront }));
        assert_eq!(excluded["deleted"], json!(2), "both storefront conversations are deleted");
        assert!(!projects(&engine).contains(&json!(storefront)));

        let announcements = server.events().subscribe();
        server.reset(server::Start::Entered).unwrap();
        let everything = json!({ "sync": true, "data": true, "edits": true, "chats": true, "watch": true, "bodies": true });
        // The new writer announces its own opening and sync too; one of the announcements is the reset's.
        let read_everything = std::iter::from_fn(|| announcements.recv_timeout(Duration::from_secs(10)).ok())
            .filter_map(events::Announcement::data)
            .map(|data| serde_json::from_str::<serde_json::Value>(&data).unwrap())
            .any(|announced| announced["changes"] == everything);
        assert!(read_everything, "browsers read everything again");
        let fresh = server.engine();
        let restored = projects(&fresh);
        let expected = [
            json!(data.path().join("store").join("store").join("script-output")),
            json!(storefront),
            json!(billing),
            json!(""),
        ];
        assert_eq!(restored.len(), expected.len());
        assert!(expected.iter().all(|id| restored.contains(id)), "the fixture's store is back");
        let placed = reads::answer(&fresh, "placedSessions", &json!({ "projectId": billing })).unwrap();
        assert_eq!(placed, json!([]));
        fresh.writer.request_shutdown();
    }

    #[test]
    fn what_needs_the_user_follows_the_engine_and_a_first_run_reset_can_be_entered() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/engine-preview/projects.json");
        let fixture: fixture::Fixture =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let data = tempfile::tempdir().unwrap();
        let server = server::Server::start(fixture, data.path().join("store")).unwrap();
        let engine = server.engine();
        let attention = |engine: &reads::Engine| {
            let listed = reads::answer(engine, "attentionList", &json!({})).unwrap();
            listed.as_array().unwrap().iter().map(|item| item["session_id"].clone()).collect::<Vec<_>>()
        };
        // Moved to the server's start, the fixture's turns ended moments ago: the failed one leads,
        // the finished one follows and the one the user stopped needs nothing.
        assert_eq!(attention(&engine), [json!("invoice-export"), json!("checkout-layout")]);
        let ignore = json!({ "agent": "claude-code", "sessionId": "invoice-export" });
        writes::answer(&engine, "ignoreChat", &ignore).unwrap().unwrap();
        let view = json!({ "agent": "claude-code", "sessionId": "checkout-layout" });
        writes::answer(&engine, "viewChat", &view).unwrap().unwrap();
        assert_eq!(attention(&engine), Vec::<serde_json::Value>::new());

        server.reset(server::Start::FirstRun).unwrap();
        let fresh = server.engine();
        assert_eq!(reads::answer(&fresh, "firstRunDone", &json!({})).unwrap(), json!(false));
        assert_eq!(attention(&fresh).len(), 2, "a reset brings the turns back");
        writes::answer(&fresh, "finishFirstRun", &json!({})).unwrap().unwrap();
        assert_eq!(reads::answer(&fresh, "firstRunDone", &json!({})).unwrap(), json!(true));
        fresh.writer.request_shutdown();
    }

    #[test]
    fn an_agent_home_is_synced_by_the_adapters_and_its_history_read_from_the_files() {
        let path =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/engine-preview/agent-home.json");
        let fixture = fixture::Fixture::read(&path).unwrap();
        let data = tempfile::tempdir().unwrap();
        let server = server::Server::start(fixture, data.path().join("server")).unwrap();
        let engine = server.engine();

        let health = reads::answer(&engine, "sourceHealth", &json!({})).unwrap();
        let read: Vec<_> = health
            .as_array()
            .unwrap()
            .iter()
            .map(|source| (source["agent"].clone(), source["sessions"].clone()))
            .collect();
        assert_eq!(read, [(json!("claude-code"), json!(2)), (json!("codex"), json!(2))]);
        let places = reads::answer(&engine, "sourceLocations", &json!({})).unwrap();
        let claude = Path::new(places[0]["path"].as_str().unwrap());
        assert!(claude.starts_with(data.path().join("server").join("home")), "{places}");
        assert!(claude.ends_with(Path::new(".claude").join("projects")), "{places}");
        assert_eq!(reads::answer(&engine, "sourceDirectories", &json!({})).unwrap(), json!({}));

        let session = "4f6a2b1e-1d3c-4e8a-9b7f-2c5d8e0a1b3c";
        let scope = json!({ "agent": "claude-code", "sessionId": session });
        let history = reads::answer(&engine, "chatHistory", &scope).unwrap();
        let entries = history["history"]["entries"].as_array().unwrap();
        assert_eq!(entries[0]["text"], json!("看看这个开工计划有没有正确性问题，能不能据此开工"));
        let tool = entries.iter().find(|entry| entry["kind"] == "tool").unwrap();
        let entry = json!({ "agent": "claude-code", "sessionId": session, "entryId": tool["id"] });
        let detail = reads::answer(&engine, "chatHistoryDetail", &entry).unwrap();
        assert!(detail["raw"].as_str().unwrap().contains("mcp__github__add_issue_comment"), "{detail}");
        let known =
            json!({ "agent": "claude-code", "sessionId": session, "knownRevision": history["revision"] });
        assert_eq!(reads::answer(&engine, "chatHistory", &known).unwrap()["kind"], json!("unchanged"));
        let removed =
            reads::answer(&engine, "chatHistory", &json!({ "agent": "codex", "sessionId": "gone" }));
        assert_eq!(
            serde_json::to_value(removed.unwrap_err()).unwrap(),
            json!({ "kind": "history", "reason": { "code": "conversation_removed" } }),
            "the desktop's error shape"
        );

        // The turn Catch ran ended a minute ago, so 要处理 holds it whatever the files' dates.
        let attention = reads::answer(&engine, "attentionList", &json!({})).unwrap();
        assert_eq!(attention[0]["session"]["session_id"], json!(session));

        let announcements = engine.events.subscribe();
        assert_eq!(writes::answer(&engine, "rescanSources", &json!({})).unwrap().unwrap(), json!(null));
        let synced = std::iter::from_fn(|| announcements.recv_timeout(Duration::from_secs(10)).ok())
            .filter_map(events::Announcement::data)
            .map(|data| serde_json::from_str::<serde_json::Value>(&data).unwrap())
            .any(|announced| announced["changes"]["sync"] == json!(true));
        assert!(synced, "reading the sources again announces the sync");
        engine.writer.request_shutdown();
    }
}
