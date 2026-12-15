use std::path::{Path, PathBuf};
use std::time::Duration;

use catch_domain::{BuildChannel, HostEnv, Observation};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};

use crate::archive::corrupt;
use crate::{FileKey, Reader, Result, Writer, data_dir};

/// Only the archive's stable observation/file metadata is read. No migration, index attachment,
/// transcript decoding or writable connection is needed, including for an older channel schema.
pub struct HistoricalArchive {
    conn: Connection,
}

impl HistoricalArchive {
    pub fn open(path: &Path) -> Result<Self> {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(Duration::ZERO)?;
        conn.prepare("SELECT cwd, status, data FROM observation LIMIT 0")?;
        conn.prepare("SELECT agent, path, role, excluded_by FROM source_file LIMIT 0")?;
        Ok(Self { conn })
    }

    pub fn observation(&self, cwd: &str, files: &[FileKey<'_>]) -> Result<Option<Observation>> {
        for file in files {
            let data: Option<String> = self
                .conn
                .query_row(
                    "SELECT data FROM observation WHERE cwd = ?1 AND status = 'resolved'
                 AND EXISTS (SELECT 1 FROM source_file WHERE agent = ?2 AND path = ?3
                             AND role = 'main' AND excluded_by IS NULL)",
                    params![cwd, file.agent, file.path],
                    |row| row.get(0),
                )
                .optional()?;
            if let Some(data) = data {
                return serde_json::from_str(&data).map(Some).map_err(corrupt);
            }
        }
        Ok(None)
    }
}

impl Writer {
    /// Explicit/custom profiles remain isolated even when their host names a real user's home.
    pub fn historical_channel_archives(&self, host: &HostEnv) -> Vec<PathBuf> {
        if host.var_os("CATCH_DATA_DIR").is_some() || self.data_dir != data_dir::default_data_dir(host) {
            return Vec::new();
        }
        [BuildChannel::Stable, BuildChannel::Dev, BuildChannel::Nightly, BuildChannel::Internal]
            .into_iter()
            .map(|channel| data_dir::data_dir(host, channel))
            .filter(|dir| dir != &self.data_dir)
            .map(|dir| dir.join(crate::ARCHIVE))
            .filter(|path| path.is_file())
            .collect()
    }
}

impl Reader {
    /// Existing project identities include hidden/merged projects and explicit placements.
    pub fn known_project_roots(&self) -> Result<Vec<String>> {
        let mut statement = self.conn.prepare(
            "SELECT project_id FROM idx.session WHERE project_id IS NOT NULL
             UNION SELECT project_id FROM settings.project_edit
             UNION SELECT project_id FROM settings.project_merge
             UNION SELECT into_id FROM settings.project_merge
             UNION SELECT project_id FROM settings.session_project",
        )?;
        statement.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<_>>().map_err(Into::into)
    }
}

#[cfg(test)]
mod tests {
    use catch_domain::{Cursor, DirLevel, FileRole, Fingerprint, ObservationStatus};

    use super::*;

    fn seed(writer: &mut Writer) -> Observation {
        let cursor = Cursor {
            offset: 1,
            fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
            size: 1,
            modified: 0,
            compressed: false,
        };
        for (path, role) in [("/main.jsonl", FileRole::Main), ("/side.jsonl", FileRole::Sidechain)] {
            writer.append(FileKey { agent: "claude-code", path }, role, &cursor, &["{}".into()], 1).unwrap();
        }
        let observation = Observation {
            cwd: "/project".into(),
            status: ObservationStatus::Resolved,
            levels: vec![DirLevel {
                dir: "/project".into(),
                git: None,
                markers: vec!["Cargo.toml".into()],
                remote: None,
                remote_unread: None,
            }],
            issue: None,
            needs_recheck: false,
        };
        writer.put_observation(&observation, 1).unwrap();
        observation
    }

    #[test]
    fn historical_reads_see_live_wal_without_writing_or_attaching_other_databases() {
        let data = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(data.path()).unwrap();
        let observation = seed(&mut writer);
        let path = data.path().join(crate::ARCHIVE);
        let wal = data.path().join("archive.db-wal");
        let original = (std::fs::read(&path).unwrap(), std::fs::read(&wal).unwrap());
        let history = HistoricalArchive::open(&path).unwrap();
        let key = FileKey { agent: "claude-code", path: "/main.jsonl" };
        assert_eq!(history.observation("/project", &[key]).unwrap(), Some(observation));
        let error = history.conn.execute("DELETE FROM observation", []).unwrap_err();
        assert!(
            matches!(error, rusqlite::Error::SqliteFailure(code, _) if code.code == rusqlite::ErrorCode::ReadOnly)
        );
        drop(history);
        assert_eq!(original, (std::fs::read(&path).unwrap(), std::fs::read(&wal).unwrap()));
    }

    #[test]
    fn historical_evidence_requires_the_same_main_source_and_working_directory() {
        let data = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(data.path()).unwrap();
        seed(&mut writer);
        let history = HistoricalArchive::open(&data.path().join(crate::ARCHIVE)).unwrap();
        for (cwd, agent, path) in [
            ("/different", "claude-code", "/main.jsonl"),
            ("/project", "codex", "/main.jsonl"),
            ("/project", "claude-code", "/unrelated.jsonl"),
            ("/project", "claude-code", "/side.jsonl"),
        ] {
            assert!(history.observation(cwd, &[FileKey { agent, path }]).unwrap().is_none());
        }
    }

    #[test]
    fn a_missing_historical_database_is_never_created() {
        let data = tempfile::tempdir().unwrap();
        let path = data.path().join("absent.db");
        assert!(HistoricalArchive::open(&path).is_err());
        assert!(!path.exists());
    }

    #[test]
    fn custom_and_explicit_profiles_never_consult_other_channels() {
        let home = tempfile::tempdir().unwrap();
        let mut host = HostEnv { home: home.path().into(), vars: Default::default() };
        let profile = data_dir::default_data_dir(&host);
        let channels =
            [BuildChannel::Stable, BuildChannel::Dev, BuildChannel::Nightly, BuildChannel::Internal];
        for channel in channels {
            let writer = Writer::open(&data_dir::data_dir(&host, channel)).unwrap();
            drop(writer);
        }
        let writer = Writer::open(&profile).unwrap();
        assert_eq!(writer.historical_channel_archives(&host).len(), 3);
        let custom = Writer::open(&home.path().join("custom")).unwrap();
        assert!(custom.historical_channel_archives(&host).is_empty());
        host.vars.insert("CATCH_DATA_DIR".into(), profile.into_os_string());
        assert!(writer.historical_channel_archives(&host).is_empty());
    }
}
