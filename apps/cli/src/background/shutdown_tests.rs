use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, atomic::AtomicBool};
use std::time::{Duration, Instant, UNIX_EPOCH};

use catch_domain::{Cursor, FileRole, Fingerprint, HostEnv, ParsedRecord};
use catch_source::{DiscoveredFile, Discovery, RecordStream, SourceParser, SourceReader};
use catch_store::{FileKey, QuarantineStage, Writer};

const ROOT: &str = "CATCH_TEST_BACKGROUND_TERMINATION_ROOT";

#[derive(Clone)]
struct Stalled {
    root: PathBuf,
    archive: bool,
}
impl Stalled {
    fn wait(&self) {
        std::fs::write(self.root.join("entered"), "").expect("record stalled reader entry");
        loop {
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}
impl SourceReader for Stalled {
    fn discover(&self) -> Discovery {
        Discovery {
            files: if self.archive {
                vec![]
            } else {
                vec![DiscoveredFile {
                    path: self.root.join("session.jsonl"),
                    role: FileRole::Main,
                    archived: false,
                    size: Some(1),
                    modified: Some(UNIX_EPOCH),
                }]
            },
            failures: vec![],
        }
    }
    fn open(&self, _: &DiscoveredFile, _: Option<&Cursor>) -> io::Result<Option<Box<dyn RecordStream + '_>>> {
        self.wait();
        Ok(None)
    }
    fn strip_version(&self) -> u32 {
        1
    }
    fn watch_roots(&self) -> Vec<PathBuf> {
        vec![]
    }
}
impl SourceParser for Stalled {
    fn parse(&self, _: &str) -> ParsedRecord {
        self.wait();
        ParsedRecord::default()
    }
    fn parse_version(&self) -> u32 {
        1
    }
}

#[test]
fn stalled_child() {
    let Some(root) = std::env::var_os(ROOT) else { return };
    let root = PathBuf::from(root);
    let archive = std::env::var("CATCH_TEST_BACKGROUND_PHASE").as_deref() == Ok("archive");
    let host = HostEnv { home: root.clone(), vars: Default::default() };
    let mut adapter = catch_registry::adapters(&host).remove(0);
    let stalled = Stalled { root: root.clone(), archive };
    adapter.reader = Box::new(stalled.clone());
    adapter.parser = Box::new(stalled);
    let mut store = Writer::open(&root.join("data")).unwrap();
    if archive {
        let path = root.join("session.jsonl");
        let key = FileKey { agent: adapter.id.as_str(), path: &path.to_string_lossy() };
        if store.reader().file(key).unwrap().is_none() {
            let cursor = Cursor {
                offset: 1,
                size: 1,
                modified: 0,
                compressed: false,
                fingerprint: Fingerprint { head: 0, head_len: 0, tail: 0, tail_len: 0 },
            };
            store.append(key, FileRole::Main, &cursor, &["{}".into()], 1).unwrap();
        }
    }
    let mut engine = catch_engine::Engine::new(store, vec![adapter], host);
    engine.archive_only();
    super::install(&engine, Arc::new(AtomicBool::new(false))).unwrap();
    engine.sync().unwrap();
    panic!("the test source must remain stalled");
}

fn wait_until(mut ready: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !ready() {
        assert!(Instant::now() < deadline, "child did not reach the expected boundary");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn working(root: &Path) -> bool {
    std::fs::read_dir(root.join("data/breadcrumbs"))
        .expect("read breadcrumb directory")
        .filter_map(Result::ok)
        .any(|entry| {
            entry.path().extension().is_some_and(|extension| extension == "json")
                && std::fs::read(entry.path())
                    .ok()
                    .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
                    .is_some_and(|crumb| !crumb["working"].is_null())
        })
}

#[test]
fn termination_clears_stalled_work_before_a_forced_exit_without_quarantining_it() {
    for phase in ["source", "archive"] {
        for signal in ["-TERM", "-INT"] {
            let root = tempfile::tempdir().unwrap();
            for _ in 0..2 {
                let _ = std::fs::remove_file(root.path().join("entered"));
                let mut child = Command::new(std::env::current_exe().unwrap())
                    .args(["--exact", "shutdown::tests::stalled_child"])
                    .env(ROOT, root.path())
                    .env("CATCH_TEST_BACKGROUND_PHASE", phase)
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .unwrap();
                let result = std::panic::catch_unwind(|| {
                    wait_until(|| root.path().join("entered").exists());
                    assert!(working(root.path()));
                    assert!(
                        Command::new("kill")
                            .args([signal, &child.id().to_string()])
                            .status()
                            .unwrap()
                            .success()
                    );
                    wait_until(|| !working(root.path()));
                });
                let alive = child.try_wait().unwrap().is_none();
                let _ = child.kill();
                child.wait().unwrap();
                result.unwrap();
                assert!(alive, "the signal callback must clear breadcrumbs while work is still stalled");
            }
            let host = HostEnv { home: root.path().into(), vars: Default::default() };
            let agent = catch_registry::adapters(&host).remove(0).id;
            let mut engine =
                catch_engine::Engine::new(Writer::open(&root.path().join("data")).unwrap(), vec![], host);
            engine.archive_only();
            engine.sync().unwrap();
            let path = root.path().join("session.jsonl");
            let stage = if phase == "source" { QuarantineStage::Source } else { QuarantineStage::Archive };
            assert!(
                engine
                    .reader()
                    .file_quarantine(FileKey { agent: agent.as_str(), path: &path.to_string_lossy() }, stage)
                    .unwrap()
                    .is_none()
            );
        }
    }
}
