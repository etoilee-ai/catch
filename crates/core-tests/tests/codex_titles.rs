//! Title-only source changes must flow through the same sync as conversation records.
use std::path::PathBuf;

use catch_store::Reader;

const SESSION: &str = "00000000-0000-4000-8000-000000000001";

struct Env {
    home: tempfile::TempDir,
    data: tempfile::TempDir,
    codex: PathBuf,
}

impl Env {
    fn new() -> Self {
        let home = tempfile::tempdir().expect("isolated test directory");
        let data = tempfile::tempdir().expect("isolated test directory");
        let codex = home.path().join(".codex");
        let fixture = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/codex/0.171.0-alpha.13/sessions/2026/11/23");
        let sessions = codex.join("sessions/2026/11/23");
        std::fs::create_dir_all(&sessions).expect("create isolated sessions");
        // Use the recorded main conversation, excluding its separate child thread.
        for entry in std::fs::read_dir(fixture).expect("recorded fixture directory") {
            let path = entry.expect("fixture entry").path();
            if path.to_string_lossy().ends_with("000000000001.jsonl") {
                std::fs::copy(&path, sessions.join(path.file_name().expect("fixture filename")))
                    .expect("copy recorded fixture");
            }
        }
        Self { home, data, codex }
    }

    fn engine(&self) -> catch_engine::Engine {
        let host = catch_domain::HostEnv { home: self.home.path().into(), vars: Default::default() };
        catch_engine::Engine::new(
            catch_store::Writer::open(self.data.path()).expect("open isolated profile"),
            catch_registry::adapters(&host),
            host,
        )
    }

    fn title(&self, title: &str) {
        use std::io::Write;
        let row =
            serde_json::json!({"id": SESSION, "thread_name": title, "updated_at": "2000-01-01T00:00:00Z"});
        writeln!(
            std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(self.codex.join("session_index.jsonl"))
                .expect("open isolated title index"),
            "{row}"
        )
        .expect("append source title");
    }
}

#[test]
fn title_only_changes_refresh_search_and_readers_without_new_activity() {
    use catch_store::NameQuery;
    let env = Env::new();
    let mut engine = env.engine();
    engine.sync().unwrap();
    let reader = Reader::open(env.data.path()).unwrap();
    let before = reader.session("codex", SESSION).unwrap().unwrap();
    env.title("Release preview");
    let report = engine.sync().unwrap();
    assert!(report.changed);
    assert_eq!(report.files_read, 0);
    assert_eq!(
        reader.session("codex", SESSION).unwrap().unwrap().source_title.as_deref(),
        Some("Release preview")
    );
    env.title("Ship package");
    assert!(engine.sync().unwrap().changed);
    assert_eq!(
        reader.session("codex", SESSION).unwrap().unwrap().source_title.as_deref(),
        Some("Ship package")
    );
    assert!(reader.search_titles(&NameQuery::new("Release").unwrap(), 10).unwrap().0.is_empty());
    assert_eq!(reader.search_titles(&NameQuery::new("Ship").unwrap(), 10).unwrap().0.len(), 1);
    let after = reader.session("codex", SESSION).unwrap().unwrap();
    assert_eq!((before.updated_at, before.turn_count), (after.updated_at, after.turn_count));
    assert!(!engine.sync().unwrap().changed);
    drop(reader);
    drop(engine);
}

#[test]
fn archived_titles_survive_source_removal_and_a_complete_index_rebuild() {
    let env = Env::new();
    env.title("Keep this name");
    let mut engine = env.engine();
    engine.sync().unwrap();
    let sessions = env.codex.join("sessions/2026/11/23");
    let main = std::fs::read_dir(&sessions).unwrap().next().unwrap().unwrap().path();
    std::fs::create_dir_all(env.codex.join("archived_sessions")).unwrap();
    std::fs::rename(&main, env.codex.join("archived_sessions").join(main.file_name().unwrap())).unwrap();
    engine.sync().unwrap();
    assert!(engine.reader().session("codex", SESSION).unwrap().unwrap().archived);
    std::fs::remove_dir_all(&env.codex).unwrap();
    drop(engine);
    std::fs::remove_file(env.data.path().join("index.db")).unwrap();
    let mut engine = env.engine();
    let report = engine.sync().unwrap();
    assert_eq!(report.files_read, 0);
    let session = engine.reader().session("codex", SESSION).unwrap().unwrap();
    assert_eq!(session.source_title.as_deref(), Some("Keep this name"));
    assert!(session.archived);
    drop(engine);
}

#[test]
fn partial_import_publishes_the_title_with_its_first_conversation_batch() {
    use std::io::Write;
    let env = Env::new();
    env.title("Visible immediately");
    let sessions = env.codex.join("sessions/2026/11/23");
    let main = std::fs::read_dir(&sessions).unwrap().next().unwrap().unwrap().path();
    let recorded = std::fs::read_to_string(&main).unwrap();
    let older = sessions.join("rollout-older.jsonl");
    std::fs::write(&older, &recorded).unwrap();
    // Windows requires write access to change file timestamps.
    std::fs::OpenOptions::new()
        .write(true)
        .open(&older)
        .unwrap()
        .set_times(std::fs::FileTimes::new().set_modified(std::time::SystemTime::UNIX_EPOCH))
        .unwrap();
    // Repeat a recorded canonical item to cross the engine's first-publication batch size.
    let canonical = recorded.lines().last().unwrap();
    let mut file = std::fs::OpenOptions::new().append(true).open(&main).unwrap();
    for _ in 0..2_000 {
        writeln!(file, "{canonical}").unwrap();
    }
    drop(file);
    let mut engine = env.engine();
    let reader = Reader::open(env.data.path()).unwrap();
    let mut published = false;
    engine
        .sync_with(|_| {
            published = true;
            assert_eq!(
                reader.session("codex", SESSION).unwrap().unwrap().source_title.as_deref(),
                Some("Visible immediately")
            );
        })
        .unwrap();
    assert!(published);
    drop(reader);
    drop(engine);
}

#[test]
fn scheduled_passes_defer_external_names_and_preserve_archived_names_on_rebuild() {
    let env = Env::new();
    env.title("Foreground name");
    let mut scheduled = env.engine();
    scheduled.archive_only();
    assert!(scheduled.sync().unwrap().records_added > 0);
    let before = scheduled.reader().session("codex", SESSION).unwrap().unwrap();
    assert_ne!(before.source_title.as_deref(), Some("Foreground name"));
    drop(scheduled);
    let mut foreground = env.engine();
    assert_eq!(foreground.sync().unwrap().records_added, 0);
    assert_eq!(
        foreground.reader().session("codex", SESSION).unwrap().unwrap().source_title.as_deref(),
        Some("Foreground name")
    );
    drop(foreground);
    env.title("Later external name");
    // The next scheduled process projects committed titles without rereading the external index.
    std::fs::remove_file(env.data.path().join("index.db")).unwrap();
    let mut scheduled = env.engine();
    scheduled.archive_only();
    scheduled.sync().unwrap();
    let retained = scheduled.reader().session("codex", SESSION).unwrap().unwrap();
    assert_eq!(retained.source_title.as_deref(), Some("Foreground name"));
    assert_eq!((retained.updated_at, retained.turn_count), (before.updated_at, before.turn_count));
    drop(scheduled);
    let mut foreground = env.engine();
    assert_eq!(foreground.sync().unwrap().records_added, 0);
    assert_eq!(
        foreground.reader().session("codex", SESSION).unwrap().unwrap().source_title.as_deref(),
        Some("Later external name")
    );
}
