//! `catch`: sync and search Catch's data from a terminal or an agent. Writes only when the
//! desktop app is not running (one writer, ADR-0001 §8).

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use anyhow::Context;
use catch_domain::{Artifact, BuildChannel, HostEnv, Language, Millis, Terminal};
use catch_engine::writer::{SyncOutcome, sync_once};
use catch_engine::{Engine, context};
use catch_store::{BackupRun, Reader, SourceCounts, StoreError, Writer};
use clap::{Parser, Subcommand};
use complete_reads::CompleteReads;

mod complete_reads;
mod file;
mod json;
mod messages;
mod search;
#[cfg(test)]
mod skill;
mod writes;

/// The version of the app this CLI ships in, which packaging passes in (`scripts/bundle-cli.ts`);
/// a CLI built on its own reports its crate's.
const VERSION: &str = match option_env!("CATCH_RELEASE_VERSION") {
    Some(version) => version,
    None => env!("CARGO_PKG_VERSION"),
};

/// The name is the channel's command, so `--version` and the help say whose data it reads.
#[derive(Parser)]
#[command(
    name = BuildChannel::current().command(),
    version = VERSION,
    about = "Your coding agents' sessions, grouped by project",
    after_help = "messages, resume and context take a conversation's agent and session id, as search and \
                  file print them: messages <agent> <session_id>.\n\n\
                  Exit status: 0 when the command found something or did what was asked, 1 when it \
                  found nothing, 2 on an error."
)]
struct Cli {
    /// Print the result as one JSON object instead of text, with the same facts and the counts of
    /// what it leaves out. Notices and errors stay text on stderr.
    #[arg(long, global = true)]
    json: bool,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Read new session records from every agent and update the index.
    Sync,
    /// Find the conversations whose prompts or replies hold any word of the query, best match
    /// first, each with a snippet of its best message and that message's number (#N). A
    /// conversation none of whose messages holds every word is marked "some words only".
    Search {
        #[arg(required = true)]
        query: Vec<String>,
        #[arg(long, default_value_t = 20)]
        limit: u32,
    },
    /// Print a conversation's prompts and replies whole, numbered from its first, as catch search
    /// numbers the message it matched; --around N prints only the turns around message N.
    /// Sub-agents' messages and tool calls are left out; secrets are masked.
    Messages {
        /// The agent's id, as `catch search` prints it.
        agent: String,
        /// The conversation's id, as `catch search` prints it.
        session_id: String,
        /// Only the turn holding message N, with the turn before and the turn after it. A turn is a
        /// prompt of yours and the replies that follow it.
        #[arg(long, value_name = "N")]
        around: Option<u32>,
    },
    /// Reopen a conversation in its agent, in a terminal at the directory it ran in.
    Resume {
        /// The agent, e.g. claude-code.
        agent: String,
        session_id: String,
        /// apple_terminal, iterm2, windows_terminal_powershell or windows_terminal_cmd; the
        /// platform's usual terminal when left out.
        #[arg(long)]
        terminal: Option<Terminal>,
    },
    /// Print one conversation as Markdown to paste into another agent, with secrets masked.
    Context {
        /// The agent's id, as `catch search` prints it.
        agent: String,
        session_id: String,
        /// The language of the headings: zh or en.
        #[arg(long, default_value = "zh")]
        language: Language,
    },
    /// List the documents, pages, sheets and images your agents wrote, newest first.
    Artifacts {
        /// Only this project: its root directory, or "" for unclassified conversations.
        #[arg(long)]
        project: Option<String>,
    },
    /// List the conversations whose agents' write tools created or modified a file, each write
    /// with what you last said before it, and apart from them those that wrote the same file in
    /// the other worktrees of its repository. Changes made by shell commands, scripts or by hand
    /// are not recorded, so a file can have more history than this shows.
    File {
        /// The file, absolute or relative to the current directory.
        path: PathBuf,
        /// Under each write, the change it made, as long as its agent keeps the session file that
        /// recorded it; otherwise where it changed lines and how many, when Catch keeps that.
        /// Catch keeps no file contents of its own.
        #[arg(long)]
        diff: bool,
        /// Only the writes whose recorded changes added these lines of the file as it is now, such
        /// as 80-95 or 80, each with how many of them it added; with --diff, the hunks that did, or
        /// where they changed lines when Catch keeps only that.
        /// A match is evidence, not proof: the same text may have been put back by hand since.
        #[arg(long, value_parser = file::parse_lines)]
        lines: Option<file::Lines>,
    },
    /// Count your agents' writes by agent and month, and how many of them are in session files
    /// that are gone or cannot be opened. Catch keeps no file contents, so catch file --diff and
    /// --lines show a write's change only while the session file that recorded it is there. Run
    /// catch sync first: a session file an agent moved since counts as gone until then. A file
    /// that is there may still have changed since Catch read it, which catch file --diff tells.
    Writes,
    /// The uninstaller's step before it deletes this command: remove the `Path` entry the app's
    /// settings added for it, if they did (ADR-0015 §3).
    #[cfg(windows)]
    #[command(hide = true)]
    RemoveFromPath,
}

/// What a command came to, which its exit status tells a script or an agent (ADR-0015 §5).
enum Outcome {
    /// It found something or did what was asked: 0.
    Done,
    /// It looked and found nothing to list: 1.
    NothingFound,
}

impl Outcome {
    fn of_list(empty: bool) -> Self {
        if empty { Self::NothingFound } else { Self::Done }
    }
}

fn main() -> ExitCode {
    match run(Cli::parse()) {
        Ok(Outcome::Done) => ExitCode::SUCCESS,
        Ok(Outcome::NothingFound) => ExitCode::from(1),
        Err(err) => {
            eprintln!("catch: {err:#}");
            if disk_full(&err) {
                eprintln!("catch: {DISK_FULL}");
            }
            // Clap exits with 2 on a command line it cannot parse, too.
            ExitCode::from(2)
        }
    }
}

/// What a full disk asks of the user: SQLite's and the OS's words name it but not what to do.
const DISK_FULL: &str = "the disk holding Catch's data is full; free some space, then try again";

/// Whether the store failed for want of space, wherever the error that says so sits in the chain.
fn disk_full(err: &anyhow::Error) -> bool {
    err.chain().filter_map(|cause| cause.downcast_ref::<StoreError>()).any(StoreError::is_disk_full)
}

/// What `catch sync` says of the backup after a sync that succeeded, as the app does (ADR-0008).
/// A failed backup does not fail the sync, and the next one tries again.
fn backup_notices(backup: &Result<BackupRun, StoreError>) -> Vec<String> {
    match backup {
        Err(err) => {
            let failed = format!("could not back up Catch's data ({err}); the next sync tries again");
            if err.is_disk_full() { vec![failed, DISK_FULL.to_owned()] } else { vec![failed] }
        }
        Ok(BackupRun::LowSpace { available, needed }) => vec![format!(
            "did not back up Catch's data: its disk has {} MiB free and a backup needs {} MiB; the next sync tries again",
            available >> 20,
            needed >> 20
        )],
        Ok(BackupRun::Written(backup)) if !backup.blocks_readable => vec![
            "the new backup holds a conversation Catch cannot read; the newest backup without it is kept too"
                .to_owned(),
        ],
        Ok(_) => Vec::new(),
    }
}

fn run(cli: Cli) -> anyhow::Result<Outcome> {
    let host = catch_source::host_env_from_process().context("cannot read the local environment")?;
    let dir = catch_store::default_data_dir(&host);
    let json = cli.json;
    match cli.command {
        Command::Sync => run_sync(&dir, &host, json).map(|()| Outcome::Done),
        Command::Search { query, limit } => {
            let reader = Reader::open(&dir)?;
            let reads = CompleteReads::read(&reader, &host)?;
            search::run(&reader, &query.join(" "), limit, &reads, json)
        }
        Command::Messages { agent, session_id, around } => {
            messages::run(&Reader::open(&dir)?, &agent, &session_id, around, json)
        }
        Command::Resume { agent, session_id, terminal } => {
            let reader = Reader::open(&dir)?;
            let host = catch_registry::configured_host(&host, &reader.source_directories()?);
            let adapters = catch_registry::adapters(&host);
            let terminal = terminal.unwrap_or_else(catch_engine::resume::default_terminal);
            catch_engine::resume::resume(&adapters, &reader, &host, &agent, &session_id, terminal)?;
            Ok(Outcome::Done)
        }
        Command::Context { agent, session_id, language } => {
            run_context(&Reader::open(&dir)?, &host, &agent, &session_id, language, json)
                .map(|()| Outcome::Done)
        }
        Command::Artifacts { project } => {
            run_artifacts(&Reader::open(&dir)?, &host, project.as_deref(), json)
        }
        Command::File { path, diff, lines } => {
            let reader = Reader::open(&dir)?;
            let reads = CompleteReads::read(&reader, &host)?;
            let adapters = if diff || lines.is_some() {
                catch_registry::adapters(&catch_registry::configured_host(
                    &host,
                    &reader.source_directories()?,
                ))
            } else {
                Vec::new()
            };
            file::run(&reader, &path, &adapters, &file::Asked { diff, lines, json }, &reads)
        }
        Command::Writes => {
            let reader = Reader::open(&dir)?;
            let reads = CompleteReads::read(&reader, &host)?;
            let host = catch_registry::configured_host(&host, &reader.source_directories()?);
            writes::run(&reader, &catch_registry::adapters(&host), &reads, json)
        }
        #[cfg(windows)]
        Command::RemoveFromPath => remove_from_path(&host),
    }
}

/// Removes only the entry Catch recorded when it added it; an entry the user made for this folder
/// stays theirs, and the command fails rather than touch a `Path` it cannot read whole.
#[cfg(windows)]
fn remove_from_path(host: &HostEnv) -> anyhow::Result<Outcome> {
    use catch_engine::terminal_command::{UserPath, remove};
    let cli = std::env::current_exe().context("cannot find this command's file")?;
    remove(&UserPath::system(&cli, BuildChannel::current(), host))?;
    Ok(Outcome::Done)
}

fn run_sync(dir: &Path, host: &HostEnv, json: bool) -> anyhow::Result<()> {
    let mut engine = Engine::new(Writer::open(dir)?, Vec::new(), host.clone());
    // Index damage found here or by the sync is repaired as the app's writer repairs it. A
    // repair that cannot finish now, such as while a reader holds the index, fails this run with
    // the reason; the next writer that meets the damage checks again.
    let (_, adapters) = catch_registry::configured_adapters(host, &engine.source_directories()?);
    engine.set_adapters(adapters.into());
    let SyncOutcome { report, backup } = sync_once(&mut engine, |_| {}, |_, _| {})?;
    for notice in backup_notices(&backup) {
        eprintln!("catch: {notice}");
    }
    let sources = engine.reader().source_counts()?;
    if json {
        return json::print(&json::Synced::of(&report, &sources));
    }
    println!(
        "read {} of {} session files ({} rewritten), {} new records",
        report.files_read, report.files_seen, report.files_rewritten, report.records_added
    );
    for failure in &report.failures {
        println!("could not read {} ({}): {}", failure.path.display(), failure.agent.as_str(), failure.why());
    }
    for counts in &sources {
        println!(
            "{}: {} files, {} sessions, {} records of unknown types",
            counts.agent.as_str(),
            counts.files,
            counts.sessions,
            unknown_records(counts)
        );
    }
    Ok(())
}

/// A developer reads `catch sync`, so its count of unknown records includes unreviewed metadata.
fn unknown_records(counts: &SourceCounts) -> u32 {
    counts.unknown_records.iter().chain(&counts.unknown_metadata).map(|unknown| unknown.count).sum()
}

fn run_context(
    reader: &Reader,
    host: &HostEnv,
    agent: &str,
    session_id: &str,
    language: Language,
    json: bool,
) -> anyhow::Result<()> {
    let agents: Vec<_> =
        catch_registry::adapters(host).iter().map(catch_source::SourceAdapter::info).collect();
    let text = context::session_context(reader, &agents, agent, session_id, language)?;
    if json {
        json::print(&json::Context { markdown: &text.markdown, masked: text.masked })?;
    } else {
        print!("{}", text.markdown);
    }
    // Masking can miss a secret, so every copy says how many were masked and asks for a check
    // (ADR-0004 §4), on stderr so that stdout stays Markdown to pipe.
    let notice = match language {
        Language::Zh => format!("已打码 {} 处，粘贴前请检查", text.masked),
        Language::En => format!("{} secrets masked. Check before pasting.", text.masked),
    };
    eprintln!("catch: {notice}");
    Ok(())
}

fn run_artifacts(
    reader: &Reader,
    host: &HostEnv,
    project: Option<&str>,
    json: bool,
) -> anyhow::Result<Outcome> {
    let adapters = catch_registry::adapters(host);
    let instructions = catch_source::instruction_files(&adapters);
    let artifacts = catch_engine::artifact::artifacts(reader, host, project, &instructions)?;
    if json {
        json::print(&json::Artifacts::of(&artifacts))?;
    } else {
        if artifacts.is_empty() {
            println!("your agents have written no documents, pages, sheets or images yet");
        }
        for artifact in &artifacts {
            print_artifact(artifact);
        }
    }
    Ok(Outcome::of_list(artifacts.is_empty()))
}

fn print_artifact(artifact: &Artifact) {
    let missing = if artifact.missing { "  (moved or deleted)" } else { "" };
    println!(
        "{}  {}  {:?}  {}{missing}",
        format_time(artifact.written_at),
        artifact.agent.as_str(),
        artifact.kind,
        artifact.path
    );
    for used in &artifact.references {
        let missing = if used.missing { "  (moved or deleted)" } else { "" };
        println!("    uses {}{missing}", used.path);
    }
    if artifact.references_cut {
        println!("    and more: its links lead to more pages than Catch reads at once");
    }
}

fn project_label(project_id: &str) -> &str {
    match project_id {
        "" => "(unclassified)",
        catch_domain::PENDING_PROJECT_ID => "(pending project grouping)",
        root => root,
    }
}

fn format_time(at: Option<Millis>) -> String {
    let format = time::macros::format_description!("[year]-[month]-[day] [hour]:[minute]Z");
    at.and_then(|ms| time::OffsetDateTime::from_unix_timestamp_nanos(i128::from(ms) * 1_000_000).ok())
        .and_then(|t| t.format(&format).ok())
        .unwrap_or_else(|| "(no time)".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_full_disk_is_found_behind_the_engine_and_context() {
        let full = || StoreError::Io(std::io::ErrorKind::StorageFull.into());
        assert!(disk_full(&full().into()));
        assert!(disk_full(&anyhow::Error::from(catch_engine::EngineError::Store(full())).context("sync")));
        assert!(!disk_full(&StoreError::Io(std::io::ErrorKind::PermissionDenied.into()).into()));
    }

    #[test]
    fn a_backup_that_failed_on_a_full_disk_says_to_free_space() {
        let failed = |kind: std::io::ErrorKind| backup_notices(&Err(StoreError::Io(kind.into())));
        assert_eq!(failed(std::io::ErrorKind::StorageFull).last().map(String::as_str), Some(DISK_FULL));
        assert_eq!(failed(std::io::ErrorKind::PermissionDenied).len(), 1);
    }

    #[test]
    fn a_backup_skipped_for_want_of_room_says_how_much_there_is() {
        let skipped = backup_notices(&Ok(BackupRun::LowSpace { available: 512 << 20, needed: 2048 << 20 }));
        assert_eq!(
            skipped,
            [
                "did not back up Catch's data: its disk has 512 MiB free and a backup needs 2048 MiB; the next sync tries again"
            ]
        );
        assert!(backup_notices(&Ok(BackupRun::NotDue)).is_empty());
    }
}
