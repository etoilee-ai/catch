//! `cargo xtask corpus <dir> --preset small|large`: writes a synthetic home directory full of
//! Claude Code and Codex sessions, for measuring `catch sync` at scale (`cargo xtask scale`,
//! docs/testing.md). Tooling only: nothing here reaches the product.
//!
//! The records take their shapes from the sanitized fixtures and every word in them is filler
//! (lorem ipsum, and Chinese words meaning "synthetic sample text"). Thousands of ordinary
//! sessions spread over many projects, a few sessions of hundreds of megabytes (one of them a
//! zstd-compressed Codex rollout) and one tool result line of tens of megabytes per agent cover
//! what a heavy user's history holds. The same preset written to the same directory gives the
//! same bytes, so results can be compared across runs.

mod claude;
mod codex;
mod filler;
mod sink;

use std::path::Path;
use std::time::Instant;

use serde::{Deserialize, Serialize};

use filler::{Filler, Rng};
use sink::{Jsonl, Written};

/// Raise when the generator writes different files, so results measured on different corpora
/// are not compared as if they were the same input.
pub const VERSION: u32 = 1;
/// The manifest beside the corpus, which `cargo xtask scale` reads.
pub const MANIFEST: &str = "corpus.json";
/// The synthetic home directory inside the corpus directory.
pub const HOME: &str = "home";

const SEED: u64 = 0x00ca_7c45_eed0;
/// Sessions start in the six months from 2026-05-01.
const START_MS: u64 = 1_777_593_600_000;
const WINDOW_MS: usize = 183 * 86_400_000;

struct Preset {
    name: &'static str,
    projects: usize,
    claude_sessions: usize,
    codex_sessions: usize,
    /// Smallest and largest ordinary session, in decoded bytes.
    typical: (usize, usize),
    /// Decoded bytes of the largest sessions: a Claude Code session, a plain Codex rollout and a
    /// zstd-compressed one, which Catch decodes whole.
    large: [u64; 3],
    /// One tool result line this long per agent, in a session of its own.
    long_line: usize,
}

const PRESETS: &[Preset] = &[
    Preset {
        name: "small",
        projects: 12,
        claude_sessions: 80,
        codex_sessions: 40,
        typical: (2 << 10, 256 << 10),
        large: [12 << 20, 8 << 20, 8 << 20],
        long_line: 6 << 20,
    },
    Preset {
        name: "large",
        projects: 240,
        claude_sessions: 4000,
        codex_sessions: 2000,
        typical: (4 << 10, 1 << 20),
        large: [400 << 20, 300 << 20, 300 << 20],
        long_line: 48 << 20,
    },
];

#[derive(Debug, Serialize, Deserialize)]
pub struct Manifest {
    pub preset: String,
    pub version: u32,
    pub claude: AgentFiles,
    pub codex: AgentFiles,
    pub decoded_bytes: u64,
    pub disk_bytes: u64,
    pub largest_file_bytes: u64,
    pub longest_line_bytes: u64,
}

/// Conversations, and the files they are in: a Claude Code sub-agent's thread is a file of its
/// parent's session.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct AgentFiles {
    pub sessions: u32,
    pub files: u32,
}

impl Manifest {
    fn add(&mut self, codex: bool, file: &Written, new_session: bool) {
        let agent = if codex { &mut self.codex } else { &mut self.claude };
        agent.files += 1;
        agent.sessions += u32::from(new_session);
        self.decoded_bytes += file.decoded;
        self.disk_bytes += file.on_disk;
        self.largest_file_bytes = self.largest_file_bytes.max(file.decoded);
        self.longest_line_bytes = self.longest_line_bytes.max(file.longest_line);
    }
}

pub fn run(args: &[String]) -> Result<(), String> {
    let usage = "usage: cargo xtask corpus <dir> --preset small|large";
    let [dir, flag, name] = args else { return Err(usage.to_owned()) };
    let preset = PRESETS.iter().find(|p| flag == "--preset" && p.name == name).ok_or(usage)?;
    let work = Path::new(dir);
    if std::fs::read_dir(work).is_ok_and(|mut entries| entries.next().is_some()) {
        return Err(format!(
            "{} is not empty; write the corpus into a new or empty directory",
            work.display()
        ));
    }
    // Sessions record absolute working directories, and `cargo xtask scale` gives `catch` the
    // resolved home, so both must name the directory the same way.
    let work = std::fs::create_dir_all(work)
        .and_then(|()| work.canonicalize())
        .map_err(|err| format!("{}: {err}", work.display()))?;
    let started = Instant::now();
    let manifest = generate(&work, preset)?;
    let text = serde_json::to_string_pretty(&manifest).map_err(|err| err.to_string())? + "\n";
    std::fs::write(work.join(MANIFEST), text).map_err(|err| format!("{MANIFEST}: {err}"))?;
    eprintln!(
        "wrote {} session files ({} decoded) to {} in {:.0?}",
        manifest.claude.files + manifest.codex.files,
        size(manifest.decoded_bytes),
        work.join(HOME).display(),
        started.elapsed()
    );
    Ok(())
}

/// `12.3 MiB`.
pub fn size(bytes: u64) -> String {
    const MIB: f64 = (1 << 20) as f64;
    format!("{:.1} MiB", bytes as f64 / MIB)
}

fn generate(work: &Path, preset: &Preset) -> Result<Manifest, String> {
    let home = work.join(HOME);
    let home_text = home.to_str().ok_or("the corpus directory must be a UTF-8 path")?.to_owned();
    let filler = Filler::new(&mut Rng::new(SEED));
    let projects = projects(&home, preset.projects)?;
    let mut manifest = Manifest {
        preset: preset.name.to_owned(),
        version: VERSION,
        claude: AgentFiles::default(),
        codex: AgentFiles::default(),
        decoded_bytes: 0,
        disk_bytes: 0,
        largest_file_bytes: 0,
        longest_line_bytes: 0,
    };
    let mut corpus = Corpus { home: &home, filler: &filler, manifest: &mut manifest };
    let (lo, hi) = preset.typical;
    for index in 0..preset.claude_sessions {
        let mut rng = session_rng(1, index);
        let (target, cwd) = (rng.spread(lo, hi) as u64, pick_cwd(&mut rng, &home_text, &projects));
        corpus.claude(rng, &cwd, target, 0)?;
    }
    for index in 0..preset.codex_sessions {
        let mut rng = session_rng(2, index);
        let (target, cwd) = (rng.spread(lo, hi) as u64, pick_cwd(&mut rng, &home_text, &projects));
        corpus.codex(rng, &cwd, target, 0, false)?;
    }
    let [claude, codex, compressed] = preset.large;
    let busiest = &projects[0];
    corpus.claude(session_rng(3, 0), busiest, claude, 0)?;
    corpus.codex(session_rng(3, 1), busiest, codex, 0, false)?;
    corpus.codex(session_rng(3, 2), busiest, compressed, 0, true)?;
    corpus.claude(session_rng(3, 3), busiest, 64 << 10, preset.long_line)?;
    corpus.codex(session_rng(3, 4), busiest, 64 << 10, preset.long_line, false)?;
    Ok(manifest)
}

/// Each session draws from its own sequence, so changing one part of a preset leaves the others'
/// files as they were.
fn session_rng(kind: u64, index: usize) -> Rng {
    Rng::new(SEED ^ (kind << 48) ^ index as u64)
}

/// Project directories under `<home>/work`, which grouping observes (ADR-0001 §7): most are git
/// repositories, the others are found by their manifest file.
fn projects(home: &Path, count: usize) -> Result<Vec<String>, String> {
    let mut roots = Vec::with_capacity(count);
    for index in 0..count {
        let root = home.join("work").join(format!("project-{index:03}"));
        let made = std::fs::create_dir_all(root.join("src")).and_then(|()| {
            if index % 4 == 3 {
                std::fs::write(root.join("package.json"), "{}\n")
            } else {
                std::fs::create_dir_all(root.join(".git"))
            }
        });
        made.map_err(|err| format!("{}: {err}", root.display()))?;
        roots.push(root.to_string_lossy().into_owned());
    }
    Ok(roots)
}

/// Busy projects get most sessions; some sessions run in a subdirectory, a few in the home
/// directory itself, which leaves them unclassified.
fn pick_cwd(rng: &mut Rng, home: &str, projects: &[String]) -> String {
    if rng.one_in(40) {
        return home.to_owned();
    }
    let n = projects.len();
    let project = &projects[rng.below(n) * rng.below(n) / n];
    if rng.one_in(5) { format!("{project}/src") } else { project.clone() }
}

struct Corpus<'a> {
    home: &'a Path,
    filler: &'a Filler,
    manifest: &'a mut Manifest,
}

impl Corpus<'_> {
    fn claude(&mut self, mut rng: Rng, cwd: &str, target: u64, long_line: usize) -> Result<(), String> {
        let id = rng.uuid();
        let start_ms = START_MS + rng.below(WINDOW_MS) as u64;
        let spawns = rng.one_in(7).then(|| rng.hex(17));
        // Claude Code names a project's directory after the working directory, with every
        // character other than a letter or digit replaced by `-`.
        let encoded: String = cwd.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
        let dir = self.home.join(".claude/projects").join(encoded);
        let session = claude::Session {
            id: &id,
            cwd,
            start_ms,
            target,
            agent_id: None,
            spawns: spawns.as_deref(),
            long_line,
        };
        let mut out = Jsonl::create(&dir.join(format!("{id}.jsonl")), false)?;
        let end = claude::write(&mut out, &mut rng, self.filler, &session)?;
        self.manifest.add(false, &out.finish(end)?, true);
        if let Some(agent) = spawns.as_deref() {
            let thread = claude::Session {
                start_ms: start_ms + 2000,
                target: (target / 4).max(2 << 10),
                agent_id: Some(agent),
                spawns: None,
                long_line: 0,
                ..session
            };
            let path = dir.join(&id).join("subagents").join(format!("agent-{agent}.jsonl"));
            let mut out = Jsonl::create(&path, false)?;
            let end = claude::write(&mut out, &mut rng, self.filler, &thread)?;
            self.manifest.add(false, &out.finish(end)?, false);
        }
        Ok(())
    }

    fn codex(
        &mut self,
        mut rng: Rng,
        cwd: &str,
        target: u64,
        long_line: usize,
        zstd: bool,
    ) -> Result<(), String> {
        let id = rng.uuid();
        let start_ms = START_MS + rng.below(WINDOW_MS) as u64;
        let rollout = codex::Rollout { id: &id, cwd, start_ms, target, long_line };
        let mut path = self.home.join(".codex").join(codex::relative_path(&rollout));
        if zstd {
            path.set_extension("jsonl.zst");
        }
        let mut out = Jsonl::create(&path, zstd)?;
        let end = codex::write(&mut out, &mut rng, self.filler, &rollout)?;
        self.manifest.add(true, &out.finish(end)?, true);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn contents(dir: &Path, out: &mut Vec<(String, Vec<u8>)>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                contents(&path, out);
            } else {
                out.push((path.to_string_lossy().into_owned(), std::fs::read(&path).unwrap()));
            }
        }
    }

    /// Weekly results are compared with each other only because the corpus is the same input.
    #[test]
    fn a_preset_writes_the_same_corpus_every_time() {
        let preset = Preset {
            name: "test",
            projects: 3,
            claude_sessions: 6,
            codex_sessions: 3,
            typical: (1 << 10, 8 << 10),
            large: [64 << 10, 64 << 10, 64 << 10],
            long_line: 16 << 10,
        };
        let dir = tempfile::tempdir().unwrap();
        let mut runs = Vec::new();
        for _ in 0..2 {
            let manifest = generate(dir.path(), &preset).unwrap();
            assert_eq!((manifest.claude.sessions, manifest.codex.sessions), (8, 6));
            assert!(manifest.longest_line_bytes >= 16 << 10);
            let mut files = Vec::new();
            contents(&dir.path().join(HOME), &mut files);
            files.sort();
            runs.push(files);
            std::fs::remove_dir_all(dir.path().join(HOME)).unwrap();
        }
        assert_eq!(runs[0], runs[1]);
        dir.close().unwrap();
    }
}
