use super::*;
use std::process::Command;
use std::sync::Arc;

#[test]
fn relative_background_reads_ignore_a_protected_process_directory() {
    let protected = tempfile::tempdir().unwrap();
    let checkout = protected.path().join("worktrees/checkout");
    std::fs::create_dir_all(&checkout).unwrap();
    let output = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "files::tests::relative_reads_resolve_only_for_io_and_keep_restricted_admission",
            "--nocapture",
        ])
        .current_dir(checkout)
        .env("CATCH_TEST_DENIED_SOURCE_DIR", protected.path())
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"), "{output:?}");
}

#[test]
fn resolved_background_and_foreground_access_still_trip_source_isolation() {
    let protected = tempfile::tempdir().unwrap();
    let unrelated = tempfile::tempdir().unwrap();
    let base = protected.path().canonicalize().unwrap();
    std::fs::create_dir(base.join("source")).unwrap();
    std::fs::write(base.join("source/session"), "private sentinel").unwrap();
    for background in [false, true] {
        for operation in ["open", "metadata", "exists", "entries"] {
            let output = Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "files::isolation_tests::source_access_probe", "--nocapture"])
                .current_dir(if background { unrelated.path() } else { &base })
                .env("CATCH_TEST_DENIED_SOURCE_DIR", &base)
                .env("CATCH_TEST_FILES_BASE", &base)
                .env("CATCH_TEST_FILES_BACKGROUND", background.to_string())
                .env("CATCH_TEST_FILES_OPERATION", operation)
                .output()
                .unwrap();
            assert_eq!(output.status.code(), Some(86), "{background} {operation}: {output:?}");
        }
    }
}

#[test]
fn source_access_probe() {
    let Ok(operation) = std::env::var("CATCH_TEST_FILES_OPERATION") else { return };
    let base = PathBuf::from(std::env::var_os("CATCH_TEST_FILES_BASE").unwrap());
    let files = if std::env::var("CATCH_TEST_FILES_BACKGROUND").unwrap() == "true" {
        SourceFiles::background(&base, Some(&base), Arc::new(|| true))
    } else {
        SourceFiles::default()
    };
    let path = Path::new("source/session");
    match operation.as_str() {
        "open" => {
            let _ = files.open(path);
        }
        "metadata" => {
            let _ = files.metadata(path);
        }
        "exists" => {
            let _ = files.exists(path);
        }
        "entries" => {
            let _ = files.entries(Path::new("source"), &mut crate::Discovery::default());
        }
        _ => panic!("unknown source operation"),
    }
}
