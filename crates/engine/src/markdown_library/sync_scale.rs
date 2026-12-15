//! End-to-end measurements with the packaged CLI's sync path. Only mutate a newly generated home.
use super::{ensure_default, load};
use catch_domain::MarkdownGeneration;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    io::{BufRead, BufReader, Write},
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    process::Command,
    time::Instant,
};

#[test]
#[ignore = "release CLI and synthetic corpus for the weekly scale job"]
fn markdown_sync_at_scale() {
    let temp = tempfile::tempdir().unwrap();
    let work = temp.path().canonicalize().unwrap();
    let home = work.join("home");
    let data = work.join("data");
    let preset = std::env::var("PRESET").unwrap_or_else(|_| "small".into());
    let cli =
        PathBuf::from(std::env::var_os("CATCH_SCALE_CLI").expect("set CATCH_SCALE_CLI to the Release CLI"));
    assert!(cli.is_absolute());
    assert!(
        Command::new(env!("CARGO"))
            .args(["xtask", "corpus"])
            .arg(&work)
            .args(["--preset", &preset])
            .status()
            .unwrap()
            .success()
    );
    let corpus: Value = serde_json::from_slice(&fs::read(work.join("corpus.json")).unwrap()).unwrap();
    let count =
        corpus["claude"]["sessions"].as_u64().unwrap() + corpus["codex"]["sessions"].as_u64().unwrap();
    let mut bench = Benchmark { cli, home, data, files: BTreeMap::new(), count };
    // Import and back up before enabling export, like an existing profile adding a library.
    bench.sync();
    let storage = catch_store::Reader::open(&bench.data).unwrap().storage(&bench.data).unwrap();
    assert!(storage.copies > 0, "initial import did not produce a backup");
    {
        let mut writer = catch_store::Writer::open(&bench.data).unwrap();
        writer.finish_first_run(1).unwrap();
        ensure_default(&bench.data).unwrap();
    }
    let source = largest(&bench.home);
    println!(
        "\nCorpus | {preset} | {count} | {} | {} |",
        corpus["decoded_bytes"],
        source.metadata().unwrap().len()
    );
    bench.measure("Backfill", count);
    bench.measure("Unchanged", 0);
    let id = source.file_stem().unwrap().to_str().unwrap();
    let read = |data: &Path| {
        let path = super::target(data, None, Some("claude-code"), Some(id)).unwrap();
        fs::read_to_string(path).unwrap()
    };
    let original = read(&bench.data);
    assert!(original.matches("<!-- catch:message ").count() >= 2);
    change(&source, "append-marker", true);
    bench.measure("Append", 1);
    let appended = read(&bench.data);
    let suffix = appended.strip_prefix(&original).expect("append changed the exported history");
    assert_prompt(suffix, "append-marker");
    change(&source, "rewrite-marker", false);
    bench.measure("Rewrite", 1);
    let rewritten = read(&bench.data);
    assert_prompt(&rewritten, "rewrite-marker");
    assert!(!rewritten.contains("append-marker"));
}

fn assert_prompt(body: &str, marker: &str) {
    assert_eq!(body.matches("<!-- catch:message ").count(), 1);
    assert!(body.contains("<!-- catch:message user "));
    assert!(body.trim_end().ends_with(marker));
}

fn largest(home: &Path) -> PathBuf {
    fs::read_dir(home.join(".claude/projects"))
        .unwrap()
        .flat_map(|dir| fs::read_dir(dir.unwrap().path()).unwrap())
        .map(|f| f.unwrap().path())
        .filter(|p| p.extension().is_some_and(|ext| ext == "jsonl"))
        .max_by_key(|p| p.metadata().unwrap().len())
        .unwrap()
}

fn change(path: &Path, marker: &str, append: bool) {
    let mut rows = BufReader::new(fs::File::open(path).unwrap())
        .lines()
        .map(|row| serde_json::from_str::<Value>(&row.unwrap()).unwrap());
    let mut event = rows.find(|row| row["type"] == "user").unwrap();
    if append {
        let last = rows.by_ref().filter(|row| row["uuid"].is_string()).last().unwrap();
        event["parentUuid"] = last["uuid"].clone();
        let at = chrono::DateTime::parse_from_rfc3339(last["timestamp"].as_str().unwrap()).unwrap();
        event["timestamp"] =
            json!((at + chrono::Duration::seconds(1)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true));
    }
    drop(rows);
    let uuid =
        if append { "11111111-1111-4111-8111-111111111111" } else { "22222222-2222-4222-8222-222222222222" };
    event["uuid"] = json!(uuid);
    event["promptId"] = json!(uuid);
    event["message"] = json!({"role":"user","content":marker});
    let mut out = fs::OpenOptions::new().write(true).append(append).truncate(!append).open(path).unwrap();
    writeln!(out, "{event}").unwrap();
}

struct Benchmark {
    cli: PathBuf,
    home: PathBuf,
    data: PathBuf,
    files: BTreeMap<PathBuf, (u64, i64, i64)>,
    count: u64,
}

impl Benchmark {
    fn sync(&self) -> (f64, u64, String) {
        let start = Instant::now();
        let result = Command::new("/usr/bin/time")
            .arg(if cfg!(target_os = "macos") { "-l" } else { "-v" })
            .arg(&self.cli)
            .arg("sync")
            .env_clear()
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .env("HOME", &self.home)
            .env("CLAUDE_CONFIG_DIR", self.home.join(".claude"))
            .env("CODEX_HOME", self.home.join(".codex"))
            .env("CATCH_DATA_DIR", &self.data)
            .output()
            .unwrap();
        let seconds = start.elapsed().as_secs_f64();
        let metrics = String::from_utf8(result.stderr).unwrap();
        let stdout = String::from_utf8(result.stdout).unwrap();
        assert!(result.status.success() && !stdout.contains("could not read"), "{stdout} {metrics}");
        let rss = metrics
            .lines()
            .map(str::trim)
            .find_map(|line| {
                if let Some(kib) = line.strip_prefix("Maximum resident set size (kbytes):") {
                    Some(kib.trim().parse::<u64>().unwrap() * 1024)
                } else {
                    line.strip_suffix("maximum resident set size")?.trim().parse().ok()
                }
            })
            .expect("missing peak RSS");
        (seconds, rss, stdout)
    }

    fn measure(&mut self, phase: &str, expected: u64) {
        let (seconds, rss, stdout) = self.sync();
        if phase == "Append" {
            assert!(stdout.contains("(0 rewritten), 1 new records"), "{stdout}");
        }
        if phase == "Rewrite" {
            assert!(stdout.contains("(1 rewritten)"), "{stdout}");
        }
        let library = load(&self.data).unwrap().unwrap();
        assert_eq!(library.generation, MarkdownGeneration::Current);
        assert_eq!(library.entries.len() as u64, self.count);
        let storage = catch_store::Reader::open(&self.data).unwrap().storage(&self.data).unwrap();
        let mut files = BTreeMap::new();
        let mut written = 0;
        let mut bytes = 0;
        let mut total = 0;
        for entry in library.entries.values() {
            let path = library.root.join(&entry.relative);
            let meta = path.metadata().unwrap();
            let stamp = (meta.ino(), meta.mtime(), meta.mtime_nsec());
            total += meta.len();
            if self.files.get(&path) != Some(&stamp) {
                written += 1;
                bytes += meta.len();
            }
            assert!(files.insert(path, stamp).is_none());
        }
        assert_eq!(written, expected, "{phase} changed unexpected documents");
        let on_disk = fs::read_dir(&library.root)
            .unwrap()
            .flat_map(|dir| fs::read_dir(dir.unwrap().path()).unwrap())
            .map(|file| file.unwrap().path())
            .collect::<Vec<_>>();
        assert_eq!(on_disk.len(), files.len(), "unexpected export or staging files");
        assert!(on_disk.iter().all(|p| files.contains_key(p)));
        self.files = files;
        println!(
            "\nExport | {phase} | {seconds:.3} | {rss} | {written} | {bytes} | {} | {} | {total} | {} |",
            storage.archive, storage.index, storage.copies
        );
    }
}
