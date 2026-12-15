//! The engine the server answers from, and starting it over from the fixture. Each edit flow of the
//! browser tests starts from the same store: an exclusion deletes conversations, which no later
//! edit can bring back (ADR-0013).

use std::path::{Path, PathBuf};
use std::sync::{Arc, PoisonError, RwLock};
use std::time::{Duration, Instant};

use catch_domain::Changes;

use crate::controls::Controls;
use crate::events::Events;
use crate::faults::Faults;
use crate::fixture::Fixture;
use crate::reads::Engine;

/// How long the old writer may take to let go of the store before a reset gives up.
pub(crate) const SHUTDOWN_WAIT: Duration = Duration::from_secs(10);

pub struct Server {
    fixture: Fixture,
    /// Holds the store and the agent home, both replaced on each start.
    data: PathBuf,
    /// Kept across resets, so the browsers listening keep their stream.
    events: Arc<Events>,
    engine: RwLock<Arc<Engine>>,
    /// Kept across resets, which clear them.
    controls: Controls,
    /// Kept across resets, which meet them, until a request clears them.
    faults: Arc<Faults>,
}

impl Server {
    /// The engine over a new store in `data` holding `fixture`, once its first sync finished.
    pub fn start(fixture: Fixture, data: PathBuf) -> Result<Self, Box<dyn std::error::Error>> {
        let events = Arc::<Events>::default();
        let faults = Arc::<Faults>::default();
        let engine = start_engine(&fixture, &data, &events, &faults)?;
        let engine = RwLock::new(engine);
        Ok(Self { fixture, data, events, engine, controls: Controls::default(), faults })
    }

    pub fn engine(&self) -> Arc<Engine> {
        Arc::clone(&self.engine.read().unwrap_or_else(PoisonError::into_inner))
    }

    pub fn events(&self) -> &Events {
        &self.events
    }

    pub fn controls(&self) -> &Controls {
        &self.controls
    }

    pub fn faults(&self) -> &Faults {
        &self.faults
    }

    /// Replaces the faults in the current home and tells the browsers to read what they change. Only
    /// a home the server made takes unreadable paths: a fixture of parsed conversations names a
    /// home on this machine.
    pub fn set_faults(&self, request: crate::faults::Request) -> Result<(), String> {
        let engine = self.engine();
        let home = self.fixture.reads_agent_files().then_some(engine.host.home.as_path());
        let (changed, made) = self.faults.set(request, home);
        if changed {
            let changes = Changes::SYNC.and(Changes::DATA).and(Changes::WATCH);
            self.events.publish(changes, &[]);
        }
        made
    }

    /// Tells the scripted agent how the next connection answers; the next reset undoes it.
    pub fn control_agent(&self, request: crate::agent::Request) -> std::io::Result<()> {
        crate::agent::control(&self.data, request)
    }

    /// Hands the scripted agent's stepped turn its next updates.
    pub fn step_agent(&self, step: &crate::agent::Step) -> std::io::Result<()> {
        crate::agent::step(&self.data, step)
    }

    /// Stops the writer, puts the fixture's store back, as `start` says, and tells the browsers to
    /// read everything.
    pub fn reset(&self, start: Start) -> Result<(), Box<dyn std::error::Error>> {
        if start == Start::CliMaintenance && (!cfg!(unix) || !self.fixture.reads_agent_files()) {
            return Err("CLI maintenance requires a private Unix agent home".into());
        }
        self.controls.clear();
        let mut engine = self.engine.write().unwrap_or_else(PoisonError::into_inner);
        stop(&engine).map_err(|err| format!("reset failed: {err}; restart the server"))?;
        let fixture = Fixture {
            markdown_library: matches!(start, Start::MarkdownLibrary | Start::FirstRun),
            cli_maintenance: start == Start::CliMaintenance,
            first_run_done: self.fixture.first_run_done && start != Start::FirstRun,
            folders_allowed: match start {
                Start::FoldersUnasked => Vec::new(),
                _ => self.fixture.folders_allowed.clone(),
            },
            ..self.fixture.clone()
        };
        self.faults.release(&engine.host.home);
        *engine = start_engine(&fixture, &self.data, &self.events, &self.faults)
            .map_err(|err| format!("reset failed: {err}; restart the server"))?;
        let everything =
            Changes { sync: true, data: true, edits: true, chats: true, watch: true, bodies: true };
        self.events.publish(everything, &[]);
        Ok(())
    }
}

/// How a reset starts the store over.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Start {
    /// As the fixture holds it.
    Entered,
    /// Exercise the updater in the recorded fixture's private standalone installation.
    CliMaintenance,
    /// A desktop writer that automatically creates the Markdown library in the disposable profile.
    MarkdownLibrary,
    /// One the user has not entered yet, for the first-run screen.
    FirstRun,
    /// With no protected folder asked about yet, as before the user let Catch into one.
    FoldersUnasked,
}

fn start_engine(
    fixture: &Fixture,
    data: &Path,
    events: &Arc<Events>,
    faults: &Arc<Faults>,
) -> Result<Arc<Engine>, Box<dyn std::error::Error>> {
    empty_dir(data)?;
    let fixture = fixture.rebased(catch_domain::clock::now());
    let engine = crate::open_with(&fixture, data, Arc::clone(events), faults)?;
    if let Err(err) = crate::wait_for_sync(&engine).and_then(|()| apply_edits(&engine, &fixture.edits)) {
        engine.writer.request_shutdown();
        return Err(err);
    }
    if !faults.holds_writer() {
        return Ok(engine);
    }
    // Catch opens again on what it synced, as after a restart while catch sync runs.
    stop(&engine)?;
    faults.hold(&engine.data_dir)?;
    let (data_dir, host) = (engine.data_dir.clone(), engine.host.clone());
    Ok(crate::start_on(&fixture, data, data_dir, &host, Arc::clone(events), faults))
}

/// Stops the engine's live chats, then its writer, which lets go of the store.
fn stop(engine: &Engine) -> Result<(), String> {
    // Live chats first: they hand the turns they end to the writer.
    if let Some(chats) = &engine.chats {
        let stopped = chats.request_shutdown().wait(Instant::now() + SHUTDOWN_WAIT);
        stopped.map_err(|err| format!("the chats did not stop: {err:?}"))?;
    }
    let stopped = engine.writer.request_shutdown().wait(Instant::now() + SHUTDOWN_WAIT);
    stopped.map_err(|err| format!("the writer did not stop: {err:?}"))
}

/// Makes the fixture's edits as the UI sends them, each awaited, `{home}` in their strings standing
/// for the home.
fn apply_edits(engine: &Engine, edits: &[crate::fixture::Edit]) -> Result<(), Box<dyn std::error::Error>> {
    let home = engine.host.home.to_string_lossy().into_owned();
    for edit in edits {
        let mut args = edit.args.clone();
        with_home(&mut args, &home);
        match crate::writes::answer(engine, &edit.method, &args) {
            Some(Ok(_)) => {}
            Some(Err(err)) => return Err(format!("fixture edit {} failed: {err:?}", edit.method).into()),
            None => {
                return Err(format!("fixture edit {} is not an edit the server takes", edit.method).into());
            }
        }
    }
    Ok(())
}

fn with_home(value: &mut serde_json::Value, home: &str) {
    match value {
        serde_json::Value::String(text) => *text = text.replace("{home}", home),
        serde_json::Value::Array(items) => items.iter_mut().for_each(|item| with_home(item, home)),
        serde_json::Value::Object(fields) => fields.values_mut().for_each(|field| with_home(field, home)),
        _ => {}
    }
}

/// `data` as a new, empty directory. Not `create_dir_all`: whatever took the name since the
/// removal makes the start fail.
fn empty_dir(data: &Path) -> std::io::Result<()> {
    let removed = std::fs::remove_dir_all(data).or_else(|err| match err.kind() {
        std::io::ErrorKind::NotFound => Ok(()),
        // A server stopped while a fault held left a directory without permissions.
        std::io::ErrorKind::PermissionDenied => {
            make_removable(data);
            std::fs::remove_dir_all(data)
        }
        _ => Err(err),
    });
    removed?;
    std::fs::create_dir(data)
}

/// Gives back to every directory under `path` the permissions its removal needs, following no link.
#[cfg(unix)]
fn make_removable(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    if !std::fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir()) {
        return;
    }
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700));
    for entry in std::fs::read_dir(path).into_iter().flatten().flatten() {
        make_removable(&entry.path());
    }
}

#[cfg(not(unix))]
fn make_removable(_path: &Path) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_reset_tells_the_caller_to_restart() {
        let data = tempfile::tempdir().unwrap();
        let store = data.path().join("store");
        let fixture = Fixture {
            markdown_library: false,
            cli_maintenance: false,
            home: "/fixture".into(),
            conversations: Vec::new(),
            agent_home: Vec::new(),
            directories: Vec::new(),
            generated: Vec::new(),
            temporary_images: Vec::new(),
            runs: Vec::new(),
            first_run_done: false,
            script_documents: None,
            document_at: None,
            edits: Vec::new(),
            folders_allowed: Vec::new(),
        };
        let server = Server::start(fixture, store.clone()).unwrap();
        server.engine().writer.request_shutdown().wait(Instant::now() + SHUTDOWN_WAIT).unwrap();
        std::fs::remove_dir_all(&store).unwrap();
        std::fs::write(&store, "occupied").unwrap();

        let error = server.reset(Start::Entered).unwrap_err().to_string();
        assert!(error.contains("restart the server"), "{error}");
        // A fixture of parsed conversations names a home the server does not own.
        let unreadable = serde_json::from_value(serde_json::json!({ "unreadable": ["work"] })).unwrap();
        assert!(server.set_faults(unreadable).unwrap_err().contains("agent home"));
    }

    #[cfg(unix)]
    #[test]
    fn a_directory_left_without_permissions_is_removed_on_the_next_start() {
        use std::os::unix::fs::PermissionsExt;
        let data = tempfile::tempdir().unwrap();
        let root = data.path().join("server");
        let sessions = root.join("home/.codex/sessions");
        std::fs::create_dir_all(sessions.join("2026")).unwrap();
        std::fs::set_permissions(&sessions, std::fs::Permissions::from_mode(0o000)).unwrap();
        empty_dir(&root).unwrap();
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 0);
    }

    #[test]
    fn the_fixture_edits_are_made_once_synced_and_again_after_a_reset() {
        let data = tempfile::tempdir().unwrap();
        let fixture: Fixture = serde_json::from_value(serde_json::json!({
            "home": "/fixture",
            "conversations": [{ "agent": "claude-code", "session_id": "s", "records": [
                { "at": 1_795_000_000_000_i64, "cwd": "/fixture/work/demo",
                  "events": [{ "kind": "prompt", "text": "Lay out the page." }] }
            ] }],
            "edits": [{ "method": "changeProject", "args": {
                "projectId": "{home}/work/demo", "changes": [{ "kind": "color", "value": "blue" }]
            } }],
        }))
        .unwrap();
        let server = Server::start(fixture, data.path().join("store")).unwrap();
        let color = || {
            let projects =
                crate::reads::answer(&server.engine(), "listProjects", &serde_json::json!({})).unwrap();
            projects[0]["color"].clone()
        };
        assert_eq!(color(), "blue");
        server.reset(Start::Entered).unwrap();
        assert_eq!(color(), "blue");
        server.engine().writer.request_shutdown().wait(Instant::now() + SHUTDOWN_WAIT).unwrap();
    }
}
