//! Source health (PRD FR-07, FR-08): what each agent's sources hold, what the latest sync could not
//! read and when one last read everything, and the diagnostics text the user copies into a report.

use catch_domain::SystemText;
use std::collections::HashMap;
use std::fmt::Write as _;
use std::io::ErrorKind;
use std::path::Path;

use catch_domain::{AgentId, AgentInfo, LocationStatus, Millis, SourceHealth, SourceLocation, Unreadable};
use catch_source::SourceAdapter;
use catch_store::{Reader, StoreError};

use crate::backup::BackupMiss;
use crate::{ReadFailure, SyncReport};

/// What the syncs since Catch started found, per agent, and the backup after them.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SyncRuns {
    /// When a sync last read every file of an agent.
    complete: HashMap<AgentId, Millis>,
    /// What the latest sync could not read.
    failures: Vec<ReadFailure>,
    /// The latest backup that was due and was not written, while no backup was written since.
    pub(crate) backup_miss: Option<BackupMiss>,
}

impl SyncRuns {
    /// Returns the agents the sync that `report`s on read every file of.
    pub(crate) fn record<'a>(
        &mut self,
        agents: &'a [AgentId],
        report: &SyncReport,
        at: Millis,
    ) -> Vec<&'a AgentId> {
        let complete: Vec<_> = agents
            .iter()
            .filter(|&agent| !report.failures.iter().any(|failure| &failure.agent == agent))
            .collect();
        for &agent in &complete {
            self.complete.insert(agent.clone(), at);
        }
        self.failures.clone_from(&report.failures);
        complete
    }
}

/// The directories each agent keeps its sessions in, and whether they exist on this computer. It
/// needs no stored data, so the first run can show it before anything has been read.
pub fn locations(adapters: &[SourceAdapter]) -> Vec<SourceLocation> {
    adapters
        .iter()
        .flat_map(|adapter| {
            adapter.reader.watch_roots().into_iter().map(|root| SourceLocation {
                agent: adapter.id.clone(),
                path: root.display().to_string(),
                status: status(&root),
            })
        })
        .collect()
}

/// Unlike `Path::is_dir`, keeps a failure to look apart from an absent directory, so a directory
/// the user cannot reach is not reported as missing.
fn status(root: &Path) -> LocationStatus {
    catch_source::assert_test_source_path(root);
    match std::fs::metadata(root) {
        Ok(metadata) if metadata.is_dir() => LocationStatus::Found,
        Ok(_) => LocationStatus::Missing,
        Err(err) if matches!(err.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => {
            LocationStatus::Missing
        }
        Err(err) => LocationStatus::Unreadable {
            reason: SystemText::of(&err),
            permission_denied: err.kind() == ErrorKind::PermissionDenied,
        },
    }
}

/// A configuration directory must contain at least one session location the adapter can list.
pub(crate) fn validate_source_directory(adapter: &SourceAdapter) -> Result<(), crate::EngineError> {
    use catch_domain::SourceDirectoryIssue;

    let roots = adapter.reader.watch_roots();
    let mut failure = None;
    for root in &roots {
        catch_source::assert_test_source_path(root);
        match std::fs::read_dir(root) {
            Ok(_) => return Ok(()),
            Err(error) if error.kind() == ErrorKind::NotFound => (),
            Err(error) => {
                failure = Some(SourceDirectoryIssue::Unreadable {
                    path: root.to_string_lossy().into_owned(),
                    detail: SystemText::of(&error),
                });
            }
        }
    }
    Err(failure
        .unwrap_or_else(|| SourceDirectoryIssue::MissingSessions {
            agent: adapter.name.clone(),
            folders: roots.iter().filter_map(|root| root.file_name()?.to_str().map(str::to_owned)).collect(),
        })
        .into())
}

/// Every agent this build reads, those with nothing archived yet included.
pub fn sources(
    reader: &Reader,
    agents: &[AgentInfo],
    runs: &SyncRuns,
) -> catch_store::Result<Vec<SourceHealth>> {
    let counts = reader.source_counts()?;
    let complete_reads = reader.complete_reads()?;
    Ok(agents
        .iter()
        .map(|info| {
            let counted = counts.iter().find(|counts| counts.agent == info.id);
            SourceHealth {
                agent: info.id.clone(),
                files: counted.map_or(0, |c| c.files),
                sessions: counted.map_or(0, |c| c.sessions),
                versions: counted.map(|c| c.versions.clone()).unwrap_or_default(),
                unknown_records: counted.map(|c| c.unknown_records.clone()).unwrap_or_default(),
                unknown_metadata: counted.map(|c| c.unknown_metadata.clone()).unwrap_or_default(),
                last_synced: runs.complete.get(&info.id).copied(),
                last_complete_sync: complete_reads.get(info.id.as_str()).copied(),
                unreadable: runs
                    .failures
                    .iter()
                    .filter(|failure| failure.agent == info.id)
                    .map(|failure| Unreadable {
                        path: failure.path.to_string_lossy().into_owned(),
                        problem: failure.problem.clone(),
                        permission_denied: failure.permission_denied,
                    })
                    .collect(),
            }
        })
        .collect())
}

/// Only built-in labels, counts, times and fixed codes may reach the public report.
/// File paths, error text and even version and record names can contain arbitrary user data.
pub fn diagnostics(
    stored: Result<&[SourceHealth], &StoreError>,
    agents: &[AgentInfo],
    runs: &SyncRuns,
    app_version: &str,
    data_dir: &Path,
    at: Millis,
) -> String {
    let (os, arch) = (std::env::consts::OS, std::env::consts::ARCH);
    let mut out = format!("Catch {app_version} on {os} {arch}\nWritten {}\n", utc(at));
    if let Err(err) = stored {
        let _ = writeln!(out, "Stored data could not be read: {}", err.label());
    }
    for info in agents {
        let source = stored.ok().and_then(|sources| sources.iter().find(|source| source.agent == info.id));
        // The stored time also covers syncs before this start and by `catch sync`; what this run's
        // syncs found stands in when the store cannot be read.
        let last = match source {
            Some(source) => source.last_complete_sync,
            None => runs.complete.get(&info.id).copied(),
        };
        let _ = writeln!(out, "\n{} ({})", info.name, info.id.as_str());
        let _ = writeln!(out, "  last complete sync: {}", last.map_or_else(|| "not yet".to_owned(), utc));
        match source {
            Some(source) => {
                let _ = writeln!(out, "  files: {}, conversations: {}", source.files, source.sessions);
            }
            None => out.push_str("  files, conversations: unavailable\n"),
        }
        let failures = runs.failures.iter().filter(|failure| failure.agent == info.id);
        let denied = failures.clone().filter(|failure| failure.permission_denied).count();
        let other = failures.count() - denied;
        for (code, count) in [("permission_denied", denied), ("read_failed", other)] {
            if count > 0 {
                let _ = writeln!(out, "  {code}: {count}");
            }
        }
    }
    crate::backup::append_diagnostics(&mut out, data_dir, runs);
    crate::runtime_log::append_diagnostics(&mut out, data_dir, at);
    out
}

pub(crate) fn utc(at: Millis) -> String {
    let format = time::macros::format_description!("[year]-[month]-[day] [hour]:[minute]:[second]Z");
    time::OffsetDateTime::from_unix_timestamp_nanos(i128::from(at) * 1_000_000)
        .ok()
        .and_then(|time| time.format(&format).ok())
        .unwrap_or_else(|| at.to_string())
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use catch_domain::{Counted, Cursor, Event, FileRole, Fingerprint, ParsedRecord};
    use catch_store::{FileKey, Writer};

    use super::*;

    fn agents() -> Vec<AgentInfo> {
        vec![
            crate::test_support::agent_info("claude-code", "Claude Code", true),
            crate::test_support::agent_info("codex", "Codex", false),
        ]
    }

    #[test]
    fn health_counts_what_was_read_and_reports_what_was_not() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let cursor = Cursor {
            offset: 1,
            fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
            size: 1,
            modified: 0,
            compressed: false,
        };
        let key = FileKey { agent: "claude-code", path: "/home/u/.claude/projects/p/s1.jsonl" };
        writer
            .append(key, FileRole::Main, &cursor, &["{}".into(), "{}".into(), "{}".into(), "{}".into()], 1)
            .unwrap();
        let record = |events| ParsedRecord {
            session_id: Some("s1".into()),
            agent_version: Some("2.1.328".into()),
            events,
            ..Default::default()
        };
        let records = [
            (0, record(vec![Event::Prompt { text: "secret plans".into() }])),
            (1, record(vec![Event::Unknown { record_type: "queue-operation".into(), metadata: false }])),
            (2, record(vec![Event::Unknown { record_type: "queue-operation".into(), metadata: false }])),
            (3, record(vec![Event::Unknown { record_type: "permission-mode".into(), metadata: true }])),
        ];
        for work in writer.reader().pending_index_work().unwrap() {
            writer.apply_index(&work, &records, 4).unwrap();
        }

        let mut runs = SyncRuns::default();
        let failure = ReadFailure {
            permission_denied: true,
            agent: AgentId("codex".into()),
            logical_path: PathBuf::from("/home/u/.codex/sessions"),
            path: PathBuf::from("/home/u/.codex/sessions"),
            problem: catch_domain::ReadProblem::System {
                detail: SystemText::verbatim("Permission denied (os error 13)"),
            },
        };
        let ids: Vec<AgentId> = agents().into_iter().map(|info| info.id).collect();
        runs.record(&ids, &SyncReport { failures: vec![failure], ..Default::default() }, 61_000);
        // Codex was read in full before this start, by an earlier run or `catch sync`.
        writer.record_complete_reads(["codex"], 1_000).unwrap();
        writer.record_complete_reads(["claude-code"], 61_000).unwrap();
        let health = sources(writer.reader(), &agents(), &runs).unwrap();
        assert_eq!((health[0].files, health[0].sessions, health[0].last_synced), (1, 1, Some(61_000)));
        assert_eq!(health[0].last_complete_sync, Some(61_000));
        assert_eq!(health[0].unknown_records, [Counted { name: "queue-operation".into(), count: 2 }]);
        assert_eq!(health[0].unknown_metadata, [Counted { name: "permission-mode".into(), count: 1 }]);
        assert_eq!(
            (
                health[1].files,
                health[1].last_synced,
                health[1].last_complete_sync,
                health[1].unreadable.len()
            ),
            (0, None, Some(1_000), 1)
        );

        let text = diagnostics(Ok(&health), &agents(), &runs, "0.1.0", dir.path(), 0);
        assert!(text.starts_with("Catch 0.1.0 on "), "{text}");
        assert!(text.contains("\nWritten 1970-01-01 00:00:00Z\n"), "{text}");
        assert!(text.contains("Claude Code (claude-code)\n  last complete sync: 1970-01-01 00:01:01Z\n"));
        assert!(text.contains("Codex (codex)\n  last complete sync: 1970-01-01 00:00:01Z\n"), "{text}");
        assert!(text.contains("permission_denied"), "{text}");
        for private in [
            "secret plans",
            "/home/u",
            ".codex",
            "Permission denied",
            "queue-operation",
            "permission-mode",
            "2.1.328",
        ] {
            assert!(!text.contains(private), "{text}");
        }
        let missing = StoreError::Missing(PathBuf::from("/outside/private-project"));
        let text = diagnostics(Err(&missing), &agents(), &runs, "0.1.0", dir.path(), 0);
        assert!(text.contains("Stored data could not be read"));
        assert!(!text.contains("private-project"));
        assert!(text.contains("permission_denied"));
    }

    struct Roots(Vec<PathBuf>);

    impl catch_source::SourceReader for Roots {
        fn discover(&self) -> catch_source::Discovery {
            catch_source::Discovery { files: Vec::new(), failures: Vec::new() }
        }

        fn open(
            &self,
            _: &catch_source::DiscoveredFile,
            _: Option<&Cursor>,
        ) -> std::io::Result<Option<Box<dyn catch_source::RecordStream + '_>>> {
            Ok(None)
        }

        fn strip_version(&self) -> u32 {
            1
        }

        fn watch_roots(&self) -> Vec<PathBuf> {
            self.0.clone()
        }
    }

    struct Records;

    impl catch_source::SourceParser for Records {
        fn parse_version(&self) -> u32 {
            1
        }

        fn parse(&self, _: &str) -> ParsedRecord {
            ParsedRecord::default()
        }
    }

    fn adapter(id: &str, roots: &[&Path]) -> SourceAdapter {
        SourceAdapter {
            id: AgentId(id.into()),
            name: id.into(),
            reader: Box::new(Roots(roots.iter().map(|root| root.to_path_buf()).collect())),
            parser: Box::new(Records),
            resume: None,
            setup: crate::test_support::SETUP,
        }
    }

    #[test]
    fn the_first_run_names_every_place_an_agent_keeps_sessions_and_whether_it_exists() {
        let home = tempfile::tempdir().unwrap();
        let projects = home.path().join(".claude/projects");
        std::fs::create_dir_all(&projects).unwrap();
        let sessions = home.path().join(".codex/sessions");
        // A file where the directory would be holds no sessions either.
        let file = home.path().join("sessions.txt");
        std::fs::write(&file, "").unwrap();
        let found = locations(&[adapter("claude-code", &[&projects]), adapter("codex", &[&sessions, &file])]);
        let place = |agent: &str, path: &Path, status| SourceLocation {
            agent: AgentId(agent.into()),
            path: path.display().to_string(),
            status,
        };
        assert_eq!(
            found,
            [
                place("claude-code", &projects, LocationStatus::Found),
                place("codex", &sessions, LocationStatus::Missing),
                place("codex", &file, LocationStatus::Missing),
            ]
        );
    }

    #[test]
    fn an_explicit_agent_directory_must_contain_readable_session_roots() {
        let home = tempfile::tempdir().unwrap();
        let sessions = home.path().join("sessions");
        let archived = home.path().join("archived_sessions");
        let source = adapter("codex", &[&sessions, &archived]);
        assert!(validate_source_directory(&source).unwrap_err().to_string().contains("sessions"));
        std::fs::create_dir(&archived).unwrap();
        assert!(validate_source_directory(&source).is_ok());
    }

    /// A directory the system cannot look into may hold sessions, so it is not called missing. A
    /// symbolic link loop stands in for a denied parent, which would not fail when run as root.
    #[cfg(unix)]
    #[test]
    fn a_place_that_cannot_be_looked_at_is_not_reported_missing() {
        let home = tempfile::tempdir().unwrap();
        let claude = home.path().join(".claude");
        std::os::unix::fs::symlink(&claude, &claude).unwrap();
        let projects = claude.join("projects");
        let reason = SystemText::of(&std::fs::metadata(&projects).expect_err("a loop cannot be followed"));
        let [place] = locations(&[adapter("claude-code", &[&projects])]).try_into().unwrap();
        assert_eq!(place.status, LocationStatus::Unreadable { reason, permission_denied: false });
    }
}
