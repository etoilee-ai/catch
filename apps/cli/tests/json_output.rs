//! Each command's output in both formats over a recorded Codex session, so that what agents read
//! changes only on purpose and `--json` keeps the facts the text gives (ADR-0015 §5).
use std::path::{Path, PathBuf};
use std::process::Command;

/// The recorded session is moved into a repository that holds the file it wrote, so that
/// `--lines` can match it, and paths are written as `<repo>` in the snapshot. The session ran on
/// Linux: no Windows path spells the files it wrote.
#[cfg(unix)]
#[test]
fn every_command_prints_the_same_facts_as_text_and_as_json() {
    let home = tempfile::tempdir().expect("isolated test directory");
    let data = tempfile::tempdir().expect("isolated test directory");
    let fresh = tempfile::tempdir().expect("isolated test directory");
    let repo = tempfile::tempdir().expect("isolated test directory");
    let codex = home.path().join(".codex");
    copy_dir(&PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/codex/0.170.0"), &codex);
    let session = "01a1f812-8d57-7393-87df-7cfc4fefbfb3";
    let recorded = codex.join(format!("sessions/2026/11/20/rollout-2026-11-20T08-28-47-{session}.jsonl"));
    // As Catch reports it: macOS's temporary directory lies behind a symbolic link.
    let repo_path = repo.path().canonicalize().expect("temporary repository");
    let root = repo_path.to_str().expect("UTF-8 temporary path");
    let name = repo_path.file_name().and_then(|name| name.to_str()).expect("temporary name");
    let text = std::fs::read_to_string(&recorded).expect("recorded session");
    std::fs::write(&recorded, text.replace("/TMP/fixture-repo", root)).expect("move the session");
    std::fs::create_dir(repo_path.join("src")).expect("create the repository");
    let calc = "def add(a, b):\n    return a + b\n\n\ndef sub(a, b):\n    return a - b\n\n\ndef subtract(a, b):\n    return a - b\n";
    std::fs::write(repo_path.join("src/calc.py"), calc).expect("write calc.py");
    let calc = format!("{root}/src/calc.py");

    let run = |data: &Path, args: &[&str]| {
        let output = Command::new(env!("CARGO_BIN_EXE_catch"))
            .args(args)
            .env("HOME", home.path())
            .env("USERPROFILE", home.path())
            .env("CODEX_HOME", &codex)
            .env("CLAUDE_CONFIG_DIR", home.path().join(".claude"))
            .env("CATCH_DATA_DIR", data)
            .output()
            .expect("run catch");
        let text = |bytes: Vec<u8>| {
            let text = String::from_utf8(bytes).expect("UTF-8 output");
            text.replace(root, "<repo>").replace(name, "<repo name>")
        };
        // 0 when it found something, 1 when nothing; an error (2) fails the test.
        let code = output.status.code().expect("catch exits");
        assert!(code < 2, "catch {args:?}: {}", text(output.stderr.clone()));
        (code, text(output.stdout), text(output.stderr))
    };
    // Both formats of one command, the JSON laid out one member per line in the order printed. A
    // sync changes what the next one reads, so the JSON one reads into `json_data`.
    let both_in = |json_data: &Path, args: &[&str]| {
        let (code, stdout, stderr) = run(data.path(), args);
        let mut json_args = vec!["--json"];
        json_args.extend(args);
        let (json_code, json, json_stderr) = run(json_data, &json_args);
        assert_eq!(json_stderr, stderr, "notices stay the same with --json");
        assert_eq!(json_code, code, "so does the exit status");
        assert_eq!(json.lines().count(), 1, "one JSON object per run: {json}");
        serde_json::from_str::<serde_json::Value>(&json).expect("valid JSON");
        let notices = if stderr.is_empty() { String::new() } else { format!("--- stderr\n{stderr}") };
        let command = args.join(" ").replace(root, "<repo>");
        format!(
            "$ catch {command}\n{stdout}{notices}--- exit {code}\n--- --json\n{}\n",
            laid_out(json.trim_end())
        )
    };
    let both = |args: &[&str]| both_in(data.path(), args);

    insta::assert_snapshot!("sync", both_in(fresh.path(), &["sync"]));
    // Searches say when each agent was last read in full; a fixed time keeps their snapshots.
    let mut writer = catch_store::Writer::open(data.path()).expect("open the synced data");
    writer.record_complete_reads(["claude-code", "codex"], 1_796_660_000_000).expect("store a fixed time");
    drop(writer);
    insta::assert_snapshot!("search", both(&["search", "tests"]));
    insta::assert_snapshot!("search_some_words", both(&["search", "unittest", "deploy"]));
    insta::assert_snapshot!("context", both(&["context", "codex", session, "--language", "en"]));
    insta::assert_snapshot!("messages", both(&["messages", "codex", session]));
    insta::assert_snapshot!("artifacts", both(&["artifacts"]));
    insta::assert_snapshot!("file", both(&["file", &calc]));
    insta::assert_snapshot!("file_diff", both(&["file", &calc, "--diff"]));
    insta::assert_snapshot!("file_lines", both(&["file", &calc, "--lines", "5-10", "--diff"]));
    insta::assert_snapshot!("writes", both(&["writes"]));
    std::fs::remove_dir_all(codex.join("sessions")).expect("remove the recorded session");
    insta::assert_snapshot!("file_diff_gone", both(&["file", &calc, "--diff"]));
    insta::assert_snapshot!("file_lines_gone", both(&["file", &calc, "--lines", "5-10", "--diff"]));
    insta::assert_snapshot!("writes_gone", both(&["writes"]));
}

/// `json` with each member and element on a line of its own, keeping the order it was printed in.
fn laid_out(json: &str) -> String {
    fn newline(out: &mut String, depth: usize) {
        out.push('\n');
        out.push_str(&"  ".repeat(depth));
    }
    let mut out = String::new();
    let (mut depth, mut quoted, mut escaped) = (0usize, false, false);
    let mut chars = json.chars().peekable();
    while let Some(c) = chars.next() {
        out.push(c);
        if quoted {
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                quoted = false;
            }
        } else {
            match c {
                '"' => quoted = true,
                '{' | '[' if !matches!(chars.peek(), Some('}' | ']')) => {
                    depth += 1;
                    newline(&mut out, depth);
                }
                ',' => newline(&mut out, depth),
                ':' => out.push(' '),
                _ => {}
            }
        }
        if !quoted && !matches!(c, '{' | '[') && matches!(chars.peek(), Some('}' | ']')) {
            depth -= 1;
            newline(&mut out, depth);
        }
    }
    out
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
