//! Development-only tripwire: a test must never discover or open the user's Agent sessions.

use std::path::Path;

/// Lets test consumers disable implicit source traversal that bypasses direct path checks.
pub const TEST_ISOLATION_ENABLED: bool = cfg!(any(test, feature = "test-isolation"));

/// Enabled by adapter/app dev-dependencies, including integration tests; otherwise this is a no-op.
#[inline]
pub fn assert_test_source_path(path: &Path) {
    #[cfg(any(test, feature = "test-isolation"))]
    guard(path, false);
    #[cfg(not(any(test, feature = "test-isolation")))]
    let _ = path;
}

/// A recursive watcher must not contain a protected source anywhere below its root either.
#[inline]
pub fn assert_test_source_watch(path: &Path) {
    #[cfg(any(test, feature = "test-isolation"))]
    guard(path, true);
    #[cfg(not(any(test, feature = "test-isolation")))]
    let _ = path;
}

#[cfg(any(test, feature = "test-isolation"))]
fn guard(path: &Path, recursive: bool) {
    use std::path::PathBuf;

    // Codex worktrees can live under ~/.codex. Only this repository's real fixture directory
    // is exempt; a fixture link out to an agent home still resolves outside that directory.
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures");
    if repository_fixture(path, &fixtures) {
        return;
    }

    // Capture the parent build environment, before integration tests replace HOME/config for
    // child processes. Runtime overrides cannot erase the real protected roots or ban fixtures.
    #[cfg(windows)]
    let home = option_env!("USERPROFILE");
    #[cfg(not(windows))]
    let home = option_env!("HOME");
    let home = PathBuf::from(home.expect("build tests with a known home; see docs/testing.md"));
    let mut roots = vec![home.join(".claude"), home.join(".codex")];
    for root in [option_env!("CLAUDE_CONFIG_DIR"), option_env!("CODEX_HOME")].into_iter().flatten() {
        if !root.is_empty() {
            roots.push(PathBuf::from(root));
        }
    }
    if let Some(root) = std::env::var_os("CATCH_TEST_DENIED_SOURCE_DIR").filter(|value| !value.is_empty()) {
        roots.push(PathBuf::from(root));
    }
    if overlaps(path, &roots, recursive) {
        // A panic can be caught by the sync isolation being tested. Exit the individual test
        // process instead, before IO; nextest and cargo test both report a failed test run.
        eprintln!("test source isolation refused real Agent data; use a TempDir HostEnv (docs/testing.md)");
        eprintln!(
            "Use an ordinary build for manual runs: `cargo build -p catch-cli` (CLI) \
             or `cargo build -p catch-desktop` (desktop)."
        );
        std::process::exit(86);
    }
}

#[cfg(any(test, feature = "test-isolation"))]
fn repository_fixture(path: &Path, fixtures: &Path) -> bool {
    let fixtures = normalize(fixtures);
    fixtures.canonicalize().is_ok_and(|canonical| {
        normalize(&canonical) == fixtures
            && normalize(path).starts_with(&fixtures)
            && resolve(path).starts_with(&fixtures)
    })
}

#[cfg(any(test, feature = "test-isolation"))]
fn overlaps(path: &Path, roots: &[std::path::PathBuf], recursive: bool) -> bool {
    let denied = |path: &Path, root: &Path| path.starts_with(root) || (recursive && root.starts_with(path));
    let lexical = normalize(path);
    if roots.iter().any(|root| denied(&lexical, &normalize(root))) {
        return true;
    }
    // Resolve existing ancestors too, so missing descendants of a symlink remain protected.
    let resolved = resolve(path);
    roots.iter().any(|root| denied(&resolved, &resolve(root)))
}

#[cfg(any(test, feature = "test-isolation"))]
fn normalize(path: &Path) -> std::path::PathBuf {
    use std::path::{Component, PathBuf};

    let absolute = std::path::absolute(path).expect("test source path must be absolute");
    let mut normalized = PathBuf::new();
    for component in absolute.components() {
        match component {
            Component::ParentDir => {
                normalized.pop();
            }
            Component::CurDir => (),
            other => normalized.push(other.as_os_str()),
        }
    }
    #[cfg(windows)]
    {
        // Windows canonical paths may have a verbatim prefix, and paths are case insensitive.
        let text = normalized.to_string_lossy().replace('/', "\\").to_lowercase();
        if let Some(unc) = text.strip_prefix(r"\\?\unc\") {
            return PathBuf::from(format!(r"\\{unc}"));
        }
        return PathBuf::from(text.strip_prefix(r"\\?\").unwrap_or(&text));
    }
    #[cfg(not(windows))]
    normalized
}

#[cfg(any(test, feature = "test-isolation"))]
fn resolve(path: &Path) -> std::path::PathBuf {
    let absolute = std::path::absolute(path).expect("test source path must be absolute");
    let mut existing = absolute.as_path();
    let mut suffix = Vec::new();
    loop {
        if let Ok(mut canonical) = existing.canonicalize() {
            for part in suffix.iter().rev() {
                canonical.push(part);
            }
            return normalize(&canonical);
        }
        if let (Some(parent), Some(name)) = (existing.parent(), existing.file_name()) {
            suffix.push(name);
            existing = parent;
        } else {
            return normalize(&absolute);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn denied(path: &Path, roots: &[std::path::PathBuf]) -> bool {
        overlaps(path, roots, false)
    }

    #[test]
    fn repository_fixtures_are_allowed_inside_a_source_home_without_allowing_its_other_files() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().canonicalize().unwrap().join(".codex");
        let fixtures = source.join("worktrees/repo/fixtures");
        std::fs::create_dir_all(&fixtures).unwrap();
        assert!(repository_fixture(&fixtures.join("record.jsonl"), &fixtures));
        assert!(!repository_fixture(&source.join("sessions/record.jsonl"), &fixtures));
        assert!(!repository_fixture(&source, &fixtures));
    }

    #[cfg(unix)]
    #[test]
    fn fixture_links_cannot_exempt_external_sessions_or_replace_the_fixture_root() {
        let temp = tempfile::tempdir().unwrap();
        let fixtures = temp.path().join("fixtures");
        let source = temp.path().join("sessions");
        std::fs::create_dir_all(&fixtures).unwrap();
        std::fs::create_dir_all(&source).unwrap();
        std::os::unix::fs::symlink(&source, fixtures.join("link")).unwrap();
        assert!(!repository_fixture(&fixtures.join("link/record.jsonl"), &fixtures));
        let linked_root = temp.path().join("linked-fixtures");
        std::os::unix::fs::symlink(&source, &linked_root).unwrap();
        assert!(!repository_fixture(&linked_root.join("record.jsonl"), &linked_root));
    }

    #[test]
    fn probe() {
        if let Some(path) = std::env::var_os("CATCH_TEST_SOURCE_PROBE") {
            if std::env::var_os("CATCH_TEST_GUARD_ONLY").is_some() {
                assert_test_source_path(Path::new(&path));
            } else {
                let _ = std::panic::catch_unwind(|| crate::read_appended(Path::new(&path), None));
            }
        }
    }

    #[test]
    fn child_environment_overrides_cannot_unprotect_the_build_users_sources() {
        #[cfg(windows)]
        let home = env!("USERPROFILE");
        #[cfg(not(windows))]
        let home = env!("HOME");
        let fixture = tempfile::tempdir().unwrap();
        for directory in [".claude", ".codex"] {
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "test_isolation::tests::probe", "--nocapture"])
                .env("HOME", fixture.path())
                .env("USERPROFILE", fixture.path())
                .env("CLAUDE_CONFIG_DIR", fixture.path())
                .env("CODEX_HOME", fixture.path())
                .env_remove("CATCH_TEST_DENIED_SOURCE_DIR")
                .env("CATCH_TEST_SOURCE_PROBE", Path::new(home).join(directory).join("session.jsonl"))
                // This branch calls only the guard: even a broken guard never opens real data.
                .env("CATCH_TEST_GUARD_ONLY", "1")
                .status()
                .unwrap();
            assert_eq!(status.code(), Some(86));
        }
    }

    #[test]
    fn source_access_fails_the_test_process_even_if_panics_would_be_caught() {
        let private = tempfile::tempdir().unwrap();
        let allowed = tempfile::tempdir().unwrap();
        let session = private.path().join("session.jsonl");
        let safe = allowed.path().join("session.jsonl");
        std::fs::write(&safe, "{}\n").unwrap();
        std::fs::write(&session, "private sentinel").unwrap();
        for (path, expected) in [(session.as_path(), 86), (safe.as_path(), 0)] {
            let output = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "test_isolation::tests::probe", "--nocapture"])
                .env("CATCH_TEST_DENIED_SOURCE_DIR", private.path())
                .env("CATCH_TEST_SOURCE_PROBE", path)
                .output()
                .unwrap();
            assert_eq!(output.status.code(), Some(expected));
            if expected == 86 {
                let advice = String::from_utf8_lossy(&output.stderr);
                assert!(advice.contains("cargo build -p catch-cli"), "{advice}");
                assert!(advice.contains("cargo build -p catch-desktop"), "{advice}");
            }
        }
        assert_eq!(std::fs::read_to_string(&session).unwrap(), "private sentinel");
    }

    #[test]
    fn sibling_names_are_allowed_but_parent_components_cannot_bypass_the_guard() {
        let root = tempfile::tempdir().unwrap();
        let denied_root = root.path().join(".claude");
        assert!(denied(&denied_root.join("projects/session.jsonl"), std::slice::from_ref(&denied_root)));
        assert!(denied(
            &root.path().join("other/../.claude/session.jsonl"),
            std::slice::from_ref(&denied_root)
        ));
        assert!(!denied(&root.path().join(".claude-fixtures/session.jsonl"), &[denied_root]));
    }

    #[test]
    fn recursive_watches_cannot_contain_a_protected_source() {
        let root = tempfile::tempdir().unwrap();
        let private = root.path().join(".claude");
        assert!(!denied(root.path(), std::slice::from_ref(&private)));
        assert!(overlaps(root.path(), std::slice::from_ref(&private), true));
        assert!(!overlaps(&root.path().join("fixtures"), &[private], true));
    }

    #[cfg(windows)]
    #[test]
    fn verbatim_unc_and_drive_paths_match_their_ordinary_spelling() {
        assert_eq!(
            normalize(Path::new(r"\\?\UNC\Server\Share\Session")),
            normalize(Path::new(r"\\server\share\session"))
        );
        assert_eq!(normalize(Path::new(r"\\?\C:\Users\Fixture")), normalize(Path::new(r"c:\users\fixture")));
    }

    #[cfg(unix)]
    #[test]
    fn links_into_protected_sources_are_refused_even_when_the_leaf_is_missing() {
        let root = tempfile::tempdir().unwrap();
        let private = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(private.path(), root.path().join("link")).unwrap();
        assert!(denied(&root.path().join("link/not-created/session.jsonl"), &[private.path().into()]));
    }
}
