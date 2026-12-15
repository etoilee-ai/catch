//! `cargo xtask scale <dir>`: measures a release build of `catch sync` over the corpus that
//! `cargo xtask corpus <dir>` wrote: the first import, a sync with nothing new, and a full
//! re-parse of the archive after deleting `index.db`, which ADR-0001 §3 says can always be rebuilt.
//! Writes `scale.json` and `scale.md` beside the corpus and adds the table to
//! `$GITHUB_STEP_SUMMARY` when it is set.
//!
//! `catch` runs with a cleared environment whose home, agent directories and `CATCH_DATA_DIR`
//! all lie inside `<dir>`, so it never reads the real `~/.claude` or `~/.codex`. Peak memory
//! comes from the OS: `/usr/bin/time -v` on Linux, `/usr/bin/time -l` on macOS.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Instant;

use serde::Serialize;

use crate::corpus::{self, Manifest, size};

#[derive(Serialize)]
struct Report {
    corpus: Manifest,
    commit: String,
    os: &'static str,
    arch: &'static str,
    runs: Vec<Run>,
}

#[derive(Serialize)]
struct Run {
    name: &'static str,
    wall_seconds: f64,
    peak_rss_bytes: u64,
    files_read: u32,
    files_seen: u32,
    records_added: u64,
    /// Sessions per agent in the index afterwards.
    sessions: BTreeMap<String, u32>,
    archive_bytes: u64,
    index_bytes: u64,
}

pub fn run(args: &[String], root: &Path) -> Result<(), String> {
    let [dir] = args else {
        return Err("usage: cargo xtask scale <dir written by cargo xtask corpus>".into());
    };
    let work = &std::path::absolute(dir).map_err(|err| format!("{dir}: {err}"))?;
    let manifest = std::fs::read_to_string(work.join(corpus::MANIFEST)).map_err(|err| {
        format!("{}: {err}; write the corpus first with `cargo xtask corpus`", work.display())
    })?;
    let manifest: Manifest = serde_json::from_str(&manifest).map_err(|err| err.to_string())?;
    let home = work.join(corpus::HOME).canonicalize().map_err(|err| format!("{}: {err}", work.display()))?;
    refuse_real_sources(&home)?;
    let catch = build_release()?;
    // Only this command's own data directory, beside a corpus manifest, is ever removed; a link
    // there is removed, not followed.
    let data = work.join("data");
    if data.symlink_metadata().is_ok() {
        std::fs::remove_dir_all(&data).map_err(|err| format!("{}: {err}", data.display()))?;
    }
    let env = [
        ("HOME", home.clone()),
        ("CLAUDE_CONFIG_DIR", home.join(".claude")),
        ("CODEX_HOME", home.join(".codex")),
        ("CATCH_DATA_DIR", data.clone()),
    ];
    let files = manifest.claude.files + manifest.codex.files;
    let expected = BTreeMap::from([
        ("claude-code".to_owned(), manifest.claude.sessions),
        ("codex".to_owned(), manifest.codex.sessions),
    ]);

    let first = sync(&catch, &env, &data, "first import")?;
    expect(first.files_read == files && first.files_seen == files, "read every corpus file", &first)?;
    expect(first.sessions == expected, "index every corpus session", &first)?;

    let unchanged = sync(&catch, &env, &data, "no-change sync")?;
    expect(unchanged.files_read == 0, "read nothing", &unchanged)?;

    for name in ["index.db", "index.db-wal", "index.db-shm"] {
        if let Err(err) = std::fs::remove_file(data.join(name))
            && err.kind() != std::io::ErrorKind::NotFound
        {
            return Err(format!("{name}: {err}"));
        }
    }
    let reparse = sync(&catch, &env, &data, "full re-parse (index.db deleted)")?;
    expect(reparse.sessions == expected, "index every corpus session again", &reparse)?;

    let report = Report {
        corpus: manifest,
        commit: crate::process::output("git", &["-C", &root.to_string_lossy(), "rev-parse", "HEAD"])?
            .trim()
            .to_owned(),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        runs: vec![first, unchanged, reparse],
    };
    publish(work, &report)
}

/// Writes the results beside the corpus and into the GitHub job summary when there is one.
fn publish(work: &Path, report: &Report) -> Result<(), String> {
    let markdown = markdown(report);
    let json = serde_json::to_string_pretty(report).map_err(|err| err.to_string())? + "\n";
    std::fs::write(work.join("scale.json"), json).map_err(|err| format!("scale.json: {err}"))?;
    std::fs::write(work.join("scale.md"), &markdown).map_err(|err| format!("scale.md: {err}"))?;
    if let Some(summary) = std::env::var_os("GITHUB_STEP_SUMMARY") {
        use std::io::Write;
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .open(&summary)
            .map_err(|err| format!("GITHUB_STEP_SUMMARY: {err}"))?;
        file.write_all(markdown.as_bytes()).map_err(|err| format!("GITHUB_STEP_SUMMARY: {err}"))?;
    }
    print!("{markdown}");
    Ok(())
}

/// The corpus home must neither be nor hold nor sit inside the agent directories of the user
/// running the measurement, whatever the corpus directory's path or links say.
fn refuse_real_sources(home: &Path) -> Result<(), String> {
    let mut roots = Vec::new();
    if let Some(real) = std::env::home_dir() {
        roots.extend([real.join(".claude"), real.join(".codex")]);
    }
    for var in ["CLAUDE_CONFIG_DIR", "CODEX_HOME"] {
        roots.extend(std::env::var_os(var).filter(|value| !value.is_empty()).map(PathBuf::from));
    }
    for root in roots {
        let root = root.canonicalize().unwrap_or(root);
        if home.starts_with(&root) || root.starts_with(home) {
            return Err(format!(
                "{} overlaps your agent sessions at {}; generate the corpus somewhere else",
                home.display(),
                root.display()
            ));
        }
    }
    Ok(())
}

/// The CLI as users get it: an optimized build without the test-isolation feature. Its path comes
/// from Cargo's own report, so the measurement runs what this build wrote wherever the target
/// directory is configured, never an older binary at a guessed path.
fn build_release() -> Result<PathBuf, String> {
    let messages = crate::process::output(
        "cargo",
        &[
            "build",
            "--release",
            "--locked",
            "-p",
            "catch-cli",
            "--bin",
            "catch",
            "--message-format=json-render-diagnostics",
        ],
    )?;
    built_executable(&messages).ok_or_else(|| "cargo build reported no `catch` executable".to_owned())
}

/// The `catch` executable among the artifacts in Cargo's JSON messages.
fn built_executable(messages: &str) -> Option<PathBuf> {
    messages.lines().filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok()).find_map(
        |message| {
            let catch = message["reason"] == "compiler-artifact" && message["target"]["name"] == "catch";
            catch.then(|| message["executable"].as_str().map(PathBuf::from)).flatten()
        },
    )
}

fn sync(catch: &Path, env: &[(&str, PathBuf)], data: &Path, name: &'static str) -> Result<Run, String> {
    let flag = match std::env::consts::OS {
        "linux" => "-v",
        "macos" => "-l",
        os => return Err(format!("measuring peak memory needs /usr/bin/time, on Linux or macOS, not {os}")),
    };
    eprintln!("── {name} ──");
    let started = Instant::now();
    let out = Command::new("/usr/bin/time")
        .arg(flag)
        .arg(catch)
        .arg("sync")
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .envs(env.iter().map(|(key, value)| (*key, value)))
        .output()
        .map_err(|err| format!("could not start /usr/bin/time ({err}); on Linux install GNU time"))?;
    let wall_seconds = started.elapsed().as_secs_f64();
    let (stdout, stderr) = (String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    eprint!("{stdout}");
    let failed = |why: &str| format!("{name}: {why}\n{stdout}{stderr}");
    if !out.status.success() {
        return Err(failed(&format!("catch sync exited with {}", out.status)));
    }
    if stdout.lines().any(|line| line.starts_with("could not read")) {
        return Err(failed("catch could not read every corpus file"));
    }
    let peak_rss_bytes =
        peak_rss(&stderr).ok_or_else(|| failed("no peak memory in /usr/bin/time's output"))?;
    let summary = parse_sync(&stdout).ok_or_else(|| failed("unexpected `catch sync` output"))?;
    if summary.unknown > 0 {
        return Err(failed(
            "the adapters call some corpus records unknown; match the generator to the fixtures",
        ));
    }
    let file_size = |name: &str| std::fs::metadata(data.join(name)).map_or(0, |meta| meta.len());
    Ok(Run {
        name,
        wall_seconds,
        peak_rss_bytes,
        files_read: summary.files_read,
        files_seen: summary.files_seen,
        records_added: summary.records_added,
        sessions: summary.sessions,
        archive_bytes: file_size("archive.db"),
        index_bytes: file_size("index.db"),
    })
}

fn expect(holds: bool, what: &str, run: &Run) -> Result<(), String> {
    if holds {
        Ok(())
    } else {
        Err(format!(
            "{}: catch sync did not {what}: read {} of {} files, sessions {:?}",
            run.name, run.files_read, run.files_seen, run.sessions
        ))
    }
}

/// Peak resident memory in bytes: GNU time prints kilobytes, macOS's prints bytes.
fn peak_rss(time_output: &str) -> Option<u64> {
    time_output.lines().map(str::trim).find_map(|line| {
        if let Some(kib) = line.strip_prefix("Maximum resident set size (kbytes):") {
            kib.trim().parse::<u64>().ok().map(|kib| kib * 1024)
        } else {
            line.strip_suffix("maximum resident set size").and_then(|bytes| bytes.trim().parse().ok())
        }
    })
}

#[derive(Debug, Default, PartialEq)]
struct SyncSummary {
    files_read: u32,
    files_seen: u32,
    records_added: u64,
    sessions: BTreeMap<String, u32>,
    unknown: u32,
}

/// Reads what `catch sync` prints: `read 3 of 5 session files (0 rewritten), 120 new records`, then
/// `<agent>: 4 files, 2 sessions, 0 records of unknown types` per agent.
fn parse_sync(stdout: &str) -> Option<SyncSummary> {
    let mut summary = SyncSummary::default();
    let mut lines = stdout.lines();
    let words: Vec<&str> = lines.next()?.split_whitespace().collect();
    match words.as_slice() {
        ["read", read, "of", seen, "session", "files", _, _, records, "new", "records"] => {
            summary.files_read = read.parse().ok()?;
            summary.files_seen = seen.parse().ok()?;
            summary.records_added = records.parse().ok()?;
        }
        _ => return None,
    }
    for line in lines {
        let (agent, counts) = line.split_once(": ")?;
        let numbers: Vec<u32> =
            counts.split(", ").filter_map(|part| part.split(' ').next()?.parse().ok()).collect();
        let [_, sessions, unknown] = numbers.as_slice() else { return None };
        summary.sessions.insert(agent.to_owned(), *sessions);
        summary.unknown += unknown;
    }
    Some(summary)
}

fn markdown(report: &Report) -> String {
    let corpus = &report.corpus;
    let largest = corpus.largest_file_bytes;
    let mut out = format!(
        "### `catch sync` at scale: {} preset, {} {}\n\n\
         Corpus v{}: {} Claude Code sessions ({} files) and {} Codex sessions ({} files), {} decoded \
         ({} on disk); largest file {}, longest line {}. Commit `{}`.\n\n\
         | Run | Wall time | Peak RSS | Peak RSS / largest file | Files read | New records | \
         archive.db | index.db |\n|---|---|---|---|---|---|---|---|\n",
        corpus.preset,
        report.os,
        report.arch,
        corpus.version,
        corpus.claude.sessions,
        corpus.claude.files,
        corpus.codex.sessions,
        corpus.codex.files,
        size(corpus.decoded_bytes),
        size(corpus.disk_bytes),
        size(largest),
        size(corpus.longest_line_bytes),
        &report.commit[..report.commit.len().min(12)],
    );
    for run in &report.runs {
        out.push_str(&format!(
            "| {} | {:.1} s | {} | {:.2}× | {} of {} | {} | {} | {} |\n",
            run.name,
            run.wall_seconds,
            size(run.peak_rss_bytes),
            run.peak_rss_bytes as f64 / largest.max(1) as f64,
            run.files_read,
            run.files_seen,
            run.records_added,
            size(run.archive_bytes),
            size(run.index_bytes)
        ));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The scheduled run reads both platforms' `time`; only one of them runs locally.
    #[test]
    fn peak_memory_is_read_from_gnu_and_macos_time() {
        let gnu = "\tCommand being timed: \"catch sync\"\n\tMaximum resident set size (kbytes): 2048\n";
        assert_eq!(peak_rss(gnu), Some(2 << 20));
        let macos = "        1.20 real         0.90 user         0.20 sys\n\
                     \x20           3145728  maximum resident set size\n\
                     \x20                 0  average shared memory size\n";
        assert_eq!(peak_rss(macos), Some(3 << 20));
    }

    #[test]
    fn the_measured_executable_is_the_one_cargo_reports() {
        let messages = concat!(
            r#"{"reason":"compiler-artifact","target":{"name":"catch_cli"},"executable":null}"#,
            "\n",
            r#"{"reason":"compiler-artifact","target":{"name":"catch"},"executable":"/build-output/release/catch"}"#,
            "\n",
            r#"{"reason":"build-finished","success":true}"#,
            "\n",
        );
        assert_eq!(built_executable(messages), Some(PathBuf::from("/build-output/release/catch")));
        assert_eq!(built_executable(r#"{"reason":"build-finished","success":true}"#), None);
    }
}
