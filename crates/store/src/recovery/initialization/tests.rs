use super::*;
use crate::{INDEX, Reader, Writer, recovery, schema};
use rusqlite::Connection;

fn legacy(dir: &Path) {
    let archive = Connection::open(dir.join(ARCHIVE)).unwrap();
    archive.execute_batch(include_str!("../../../migrations/archive/20261120000000_init.sql")).unwrap();
    archive
        .execute_batch(
            "CREATE TABLE schema_migration (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL);
         INSERT INTO schema_migration VALUES ('20261120000000_init', 0);
         INSERT INTO source_file VALUES (1, 'test', '/deleted.jsonl', 'main', 1, 0, '{}', 1);",
        )
        .unwrap();
}

#[test]
fn every_initialization_commit_boundary_resumes_after_process_exit() {
    for old in [false, true] {
        for step in ["prepared", "archive", "index", "empty-settings", "settings"] {
            let dir = tempfile::tempdir().unwrap();
            if old {
                legacy(dir.path());
            }
            let result = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "recovery::initialization::tests::interrupted_initialization",
                    "--nocapture",
                ])
                .env("CATCH_TEST_INITIALIZATION_DIR", dir.path())
                .env("CATCH_TEST_INITIALIZATION_STEP", step)
                .status()
                .unwrap();
            assert_eq!(result.code(), Some(77), "old={old} step={step}");
            drop(Writer::open(dir.path()).unwrap());
            drop(Reader::open(dir.path()).unwrap());
            assert_eq!(std::fs::read(dir.path().join(STATE)).unwrap(), b"complete\n");
            if old {
                let archive = Connection::open(dir.path().join(ARCHIVE)).unwrap();
                let path: String =
                    archive.query_row("SELECT path FROM source_file", [], |row| row.get(0)).unwrap();
                assert_eq!(path, "/deleted.jsonl");
            }
        }
    }
}

#[test]
fn interrupted_initialization() {
    let Some(dir) = std::env::var_os("CATCH_TEST_INITIALIZATION_DIR") else { return };
    let dir = Path::new(&dir);
    let step = std::env::var("CATCH_TEST_INITIALIZATION_STEP").unwrap();
    // The same lock and initialization operations as Writer::open, stopping between commits.
    let lock =
        OpenOptions::new().create(true).truncate(false).write(true).open(dir.join(crate::LOCK)).unwrap();
    lock.try_lock().unwrap();
    let _initialization = recovery::prepare(dir).unwrap();
    let exit_at = |here: &str| {
        if step == here {
            std::process::exit(77);
        }
    };
    exit_at("prepared");
    schema::migrate(&dir.join(ARCHIVE), schema::Db::Archive).unwrap();
    exit_at("archive");
    schema::migrate(&dir.join(INDEX), schema::Db::Index).unwrap();
    exit_at("index");
    std::fs::write(dir.join(SETTINGS), []).unwrap();
    exit_at("empty-settings");
    schema::migrate(&dir.join(SETTINGS), schema::Db::Settings).unwrap();
    exit_at("settings");
    panic!("unknown crash step");
}

#[test]
fn complete_and_untracked_profiles_never_recreate_authoritative_files() {
    for tracked in [true, false] {
        for file in [ARCHIVE, SETTINGS] {
            for missing in [true, false] {
                let dir = tempfile::tempdir().unwrap();
                drop(Writer::open(dir.path()).unwrap());
                if !tracked {
                    std::fs::remove_file(dir.path().join(STATE)).unwrap();
                }
                let path = dir.path().join(file);
                if missing {
                    std::fs::remove_file(&path).unwrap();
                } else {
                    std::fs::write(&path, []).unwrap();
                }
                assert!(
                    matches!(Writer::open(dir.path()), Err(StoreError::Damaged { path: failed }) if failed == path)
                );
            }
        }
    }
}

#[test]
fn interrupted_legacy_upgrade_cannot_recreate_or_ignore_damage_to_its_archive() {
    for missing in [true, false] {
        let dir = tempfile::tempdir().unwrap();
        legacy(dir.path());
        let _initialization = recovery::prepare(dir.path()).unwrap();
        let path = dir.path().join(ARCHIVE);
        if missing {
            std::fs::remove_file(&path).unwrap();
        } else {
            std::fs::write(&path, []).unwrap();
        }
        assert!(
            matches!(Writer::open(dir.path()), Err(StoreError::Damaged { path: failed }) if failed == path)
        );
    }
}

#[test]
fn unknown_or_torn_initialization_states_fail_closed() {
    for state in [b"".as_slice(), b"cresh---\n", b"comtings\n", b"future--\n"] {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(STATE), state).unwrap();
        assert!(matches!(Writer::open(dir.path()), Err(StoreError::Damaged { .. })));
        assert!(!dir.path().join(ARCHIVE).exists());
    }
}

#[test]
fn state_creation_and_completion_resume_at_each_atomic_publication_boundary() {
    for old in [false, true] {
        for phase in ["initializing", "complete"] {
            for point in ["created", "synced", "published"] {
                let dir = tempfile::tempdir().unwrap();
                if old {
                    legacy(dir.path());
                }
                let result = std::process::Command::new(std::env::current_exe().unwrap())
                    .args([
                        "--exact",
                        "recovery::initialization::tests::interrupted_state_publication",
                        "--nocapture",
                    ])
                    .env("CATCH_TEST_PROFILE_STATE_DIR", dir.path())
                    .env("CATCH_TEST_PROFILE_STATE_STEP", format!("{phase}:{point}"))
                    .status()
                    .unwrap();
                assert_eq!(result.code(), Some(77), "old={old}, {phase}:{point}");
                drop(Writer::open(dir.path()).unwrap());
                drop(Reader::open(dir.path()).unwrap());
                assert_eq!(std::fs::read(dir.path().join(STATE)).unwrap(), b"complete\n");
                assert!(!dir.path().join("profile-state.next").exists());
                if old {
                    let archive = Connection::open(dir.path().join(ARCHIVE)).unwrap();
                    let count: u32 =
                        archive.query_row("SELECT count(*) FROM source_file", [], |row| row.get(0)).unwrap();
                    assert_eq!(count, 1);
                }
            }
        }
    }
}

#[test]
fn interrupted_state_publication() {
    let Some(dir) = std::env::var_os("CATCH_TEST_PROFILE_STATE_DIR") else { return };
    drop(Writer::open(Path::new(&dir)).unwrap());
    panic!("the requested publication point must terminate the process");
}

#[test]
fn partial_staging_contents_never_override_the_last_published_state() {
    for old in [false, true] {
        for complete in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            if old {
                legacy(dir.path());
            }
            if complete {
                let _initialization = recovery::prepare(dir.path()).unwrap();
                schema::migrate(&dir.path().join(ARCHIVE), schema::Db::Archive).unwrap();
            }
            std::fs::write(dir.path().join("profile-state.next"), b"com").unwrap();
            drop(Writer::open(dir.path()).unwrap());
            assert_eq!(std::fs::read(dir.path().join(STATE)).unwrap(), b"complete\n");
        }
    }
}
