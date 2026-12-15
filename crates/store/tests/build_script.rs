//! Cargo may reuse a build-script executable across worktrees sharing a target directory.

use std::path::{Path, PathBuf};
use std::process::Command;

fn worktree(root: &Path, name: &str) -> PathBuf {
    let dir = root.join(name);
    for db in ["archive", "index", "settings"] {
        let migrations = dir.join("migrations").join(db);
        std::fs::create_dir_all(&migrations).expect("create fixture migration directory");
        std::fs::write(migrations.join("20261120000000_init.sql"), "SELECT 1;")
            .expect("write fixture migration");
    }
    dir
}

fn run(script: &Path, manifest: &Path, out: &Path) -> String {
    std::fs::create_dir_all(out).expect("create build-script output directory");
    let result = Command::new(script)
        .current_dir(manifest)
        .env("CARGO_MANIFEST_DIR", manifest)
        .env("OUT_DIR", out)
        .output()
        .expect("run compiled build script");
    assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
    std::fs::read_to_string(out.join("migrations.rs")).expect("read generated migrations")
}

#[test]
fn a_cached_build_script_embeds_the_invoking_worktrees_migrations() {
    let dir = tempfile::tempdir().unwrap();
    let first = worktree(dir.path(), "first");
    let second = worktree(dir.path(), "second");
    let new_migration = second.join("migrations").join("settings").join("20261123140000_chat_run.sql");
    std::fs::write(&new_migration, "CREATE TABLE chat_run (id INTEGER);").unwrap();
    let source = first.join("build.rs");
    std::fs::write(&source, include_str!("../build.rs")).unwrap();
    let script = dir.path().join(format!("build-script{}", std::env::consts::EXE_SUFFIX));
    let compiled = Command::new(std::env::var_os("RUSTC").unwrap_or_else(|| "rustc".into()))
        .args(["--edition=2024", "--crate-name=store_build_script"])
        .arg(&source)
        .arg("-o")
        .arg(&script)
        .env("CARGO_MANIFEST_DIR", &first)
        .output()
        .unwrap();
    assert!(compiled.status.success(), "{}", String::from_utf8_lossy(&compiled.stderr));

    let original = run(&script, &first, &dir.path().join("first-out"));
    assert!(!original.contains("20261123140000_chat_run"));
    let reused = run(&script, &second, &dir.path().join("second-out"));
    assert!(
        reused.contains(&format!("{:?}", new_migration.to_str().unwrap())),
        "a cached build script must embed the invoking worktree's new migration; see docs/testing.md\n{reused}"
    );
    for db in ["archive", "index", "settings"] {
        let current = second.join("migrations").join(db).join("20261120000000_init.sql");
        assert!(reused.contains(&format!("{:?}", current.to_str().unwrap())), "{reused}");
    }
    dir.close().unwrap();
}
