//! `catch file --diff` and `--lines` read each write's change from the session file that recorded
//! it, which the archive does not keep, so a change is shown only while the agent keeps that file,
//! and `catch writes` counts the writes that lost theirs.
use std::path::{Path, PathBuf};
use std::process::Command;

/// The recorded session ran on Linux: no Windows path spells the files it wrote.
#[cfg(unix)]
#[test]
fn a_change_is_shown_while_the_agent_keeps_the_session_that_recorded_it() {
    let home = tempfile::tempdir().expect("isolated test directory");
    let data = tempfile::tempdir().expect("isolated test directory");
    let codex = home.path().join(".codex");
    copy_dir(&PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/codex/0.170.0"), &codex);
    let catch = |args: &[&str]| {
        let output = Command::new(env!("CARGO_BIN_EXE_catch"))
            .args(args)
            .env("HOME", home.path())
            .env("USERPROFILE", home.path())
            .env("CODEX_HOME", &codex)
            .env("CLAUDE_CONFIG_DIR", home.path().join(".claude"))
            .env("CATCH_DATA_DIR", data.path())
            .output()
            .expect("run catch");
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        String::from_utf8(output.stdout).expect("UTF-8 output")
    };
    catch(&["sync"]);
    assert_eq!(catch(&["writes"]), "codex  2026-11  2 writes\n");
    let calc = "/TMP/fixture-repo/src/calc.py";
    let shown = catch(&["file", "--diff", calc]);
    let diff: Vec<_> = shown.lines().skip_while(|line| !line.starts_with("    @@")).collect();
    assert_eq!(
        diff,
        [
            "    @@ -6,1 +6,5 @@",
            "         return a - b",
            "    +",
            "    +",
            "    +def subtract(a, b):",
            "    +    return a - b",
        ],
        "{shown}"
    );
    let created = catch(&["file", "--diff", "/TMP/fixture-repo/src/notes.py"]);
    assert!(created.ends_with("    @@ -0,0 +1,1 @@\n    +NOTE = 1\n"), "{created}");

    // Without --diff the writes are listed alone, and the archive still lists them once Codex no
    // longer keeps the session.
    let listed: String = shown
        .lines()
        .take_while(|line| !line.starts_with("    @@"))
        .map(|line| format!("{line}\n"))
        .collect();
    assert_eq!(catch(&["file", calc]), listed);
    // The change is no longer shown, only where it changed lines, from the fingerprint Catch keeps.
    std::fs::remove_dir_all(codex.join("sessions")).expect("remove the recorded session");
    let gone = catch(&["file", "--diff", calc]);
    let why = "    (change not shown: the session file that recorded it is not where Catch last read it; if the agent moved it, run catch sync and try again)\n";
    assert_eq!(gone, listed + why + "    lines 6-10: 4 added, 0 removed\n");
    // Counting writes says how many lost their changes so.
    assert_eq!(catch(&["writes"]), "codex  2026-11  2 writes, 2 in session files that are gone\n");
}

/// `--lines` matches the file as it is now, so the recorded session is moved into a repository
/// that holds the files it wrote, and its Unix paths into the temporary one.
#[cfg(unix)]
#[test]
fn selected_lines_lead_to_the_write_that_added_them() {
    let home = tempfile::tempdir().expect("isolated test directory");
    let data = tempfile::tempdir().expect("isolated test directory");
    let repo = tempfile::tempdir().expect("isolated test directory");
    let codex = home.path().join(".codex");
    copy_dir(&PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/codex/0.170.0"), &codex);
    let session = codex
        .join("sessions/2026/11/20/rollout-2026-11-20T08-28-47-01a1f812-8d57-7393-87df-7cfc4fefbfb3.jsonl");
    let recorded = std::fs::read_to_string(&session).expect("recorded session");
    let root = repo.path().to_str().expect("UTF-8 temporary path");
    std::fs::write(&session, recorded.replace("/TMP/fixture-repo", root)).expect("move the session");
    let src = repo.path().join("src");
    std::fs::create_dir(&src).expect("create the repository");
    let calc = "def add(a, b):\n    return a + b\n\n\ndef sub(a, b):\n    return a - b\n\n\ndef subtract(a, b):\n    return a - b\n";
    std::fs::write(src.join("calc.py"), calc).expect("write calc.py");
    let catch = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_catch"))
            .args(args)
            .env("HOME", home.path())
            .env("USERPROFILE", home.path())
            .env("CODEX_HOME", &codex)
            .env("CLAUDE_CONFIG_DIR", home.path().join(".claude"))
            .env("CATCH_DATA_DIR", data.path())
            .output()
            .expect("run catch")
    };
    assert!(catch(&["sync"]).status.success());
    let calc = src.join("calc.py");
    let calc = calc.to_str().expect("UTF-8 temporary path");
    let lines = |which: &str, diff: bool| {
        let mut args = vec!["file", calc, "--lines", which];
        args.extend(diff.then_some("--diff"));
        let output = catch(&args);
        let text = |bytes: Vec<u8>| String::from_utf8(bytes).expect("UTF-8 output");
        (output.status.success(), text(output.stdout), text(output.stderr))
    };

    let (ok, added, _) = lines("9-10", false);
    assert!(ok);
    let writes: Vec<_> = added.lines().filter(|line| line.starts_with("  2026")).collect();
    assert_eq!(writes, ["  2026-11-20 08:29Z  modified: added all 2 selected lines"], "{added}");

    // Line 6 was there before: the write kept it, and nothing recorded adding it.
    let (ok, kept, _) = lines("5-10", true);
    assert!(ok);
    let shown: Vec<_> = kept.lines().filter(|line| !line.starts_with("    after you said")).skip(2).collect();
    assert_eq!(
        shown,
        [
            "  2026-11-20 08:29Z  modified: added 2 of 4 non-blank selected lines: 9-10",
            "    @@ -6,1 +6,5 @@",
            "         return a - b",
            "    +",
            "    +",
            "    +def subtract(a, b):",
            "    +    return a - b",
            "no change Catch read added lines 5-6; Catch does not see changes made by shell commands, scripts or by hand",
        ],
        "{kept}"
    );

    let (ok, _, blank) = lines("7-8", false);
    assert!(!ok);
    assert!(blank.ends_with("are blank: choose lines with something to match\n"), "{blank}");
    let (ok, _, past) = lines("11", false);
    assert!(!ok);
    assert!(past.ends_with("has 10 lines: choose lines from 1 to 10\n"), "{past}");

    // Once Codex no longer keeps the session, the fingerprint Catch archived of the change tells the
    // same lines from the one it kept, without telling how closely they match, and where the hunk
    // that added them changed lines.
    std::fs::remove_dir_all(codex.join("sessions")).expect("remove the recorded session");
    let (ok, gone, notices) = lines("5-10", true);
    assert!(ok);
    let shown: Vec<_> = gone.lines().filter(|line| !line.starts_with("    after you said")).skip(2).collect();
    assert_eq!(
        shown,
        [
            "  2026-11-20 08:29Z  modified: added 2 of 4 non-blank selected lines by its fingerprint: 9-10",
            "    (change not shown: the session file that recorded it is not where Catch last read it; if the agent moved it, run catch sync and try again)",
            "    lines 6-10: 4 added, 0 removed",
            "no change Catch read added lines 5-6; Catch does not see changes made by shell commands, scripts or by hand",
        ],
        "{gone}"
    );
    assert!(
        notices.contains("catch: 1 write was matched on the fingerprint Catch keeps of its change"),
        "{notices}"
    );
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).expect("create isolated directory");
    for entry in std::fs::read_dir(from).expect("recorded fixture directory") {
        let path = entry.expect("fixture entry").path();
        let target = to.join(path.file_name().expect("fixture name"));
        if path.is_dir() {
            copy_dir(&path, &target);
        } else {
            std::fs::copy(&path, &target).expect("copy recorded fixture");
        }
    }
}
