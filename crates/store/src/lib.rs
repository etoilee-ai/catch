//! Catch's storage: the archive of what was read, the rebuildable index, search, and the writer
//! lock. The only crate that knows SQLite; callers use typed methods and never see tables.
//!
//! Open a [`Writer`] to change data (one process at a time, held by an OS file lock) or a
//! [`Reader`] to query while another process writes.

mod activity;
mod archive;
mod archive_redaction;
mod backup;
mod chat_runs;
mod complete_reads;
mod counts;
mod data_dir;
mod document_bodies;
mod documents;
mod file_history;
mod fts;
mod index;
mod input_provenance;
mod input_receipts;
mod local_data;
mod message_search;
mod parser_version;
mod paths;
mod project_history;
mod project_listing;
mod project_observations;
mod prompts;
mod purge;
mod quarantine;
mod query;
#[cfg(test)]
mod query_plans;
mod query_sql;
mod read_snapshot;
mod recover;
mod recovery;
mod renames;
mod repair;
mod schema;
mod search;
#[cfg(any(test, feature = "retrieval-candidates"))]
mod search_candidates;
mod session_history;
mod session_order;
mod settings;
pub use local_data::Storage;
mod source_titles;
mod space;
mod worktrees;
mod write_sources;

use std::fs::{File, OpenOptions};
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};

pub use activity::ACTIVITY_GAP;
pub use archive::{FileKey, FileState, RecordWriter, RecordsWrite};
pub use backup::{BACKUP_INTERVAL, Backup, BackupRun, backup_restores, damaged_copies_kept, newest_backup};
pub use catch_domain::QuarantineReason;
pub use data_dir::default_data_dir;
pub use document_bodies::DocumentVersion;
pub use documents::{DOCUMENT_WINDOW_MARGIN, DocumentSession};
pub use index::{GroupScope, GroupingSession, IndexFacts, IndexWork};
pub use message_search::{ConversationHit, Said};
pub use paths::{dir_key, is_under};
pub use project_history::HistoricalArchive;
pub use prompts::{PromptChoice, PromptDecision, StoredPrompt};
pub use quarantine::{FileQuarantine, QuarantineStage};
pub use query::SourceCounts;
pub use recover::{DroppedFile, Recovered, Recovery, recover, recovery_offer, restorable_backup};
pub use recovery::RecoveryRequest;
pub use search::{Listing, NameQuery, SearchFile};
#[cfg(any(test, feature = "retrieval-candidates"))]
pub use search_candidates::{Candidate, CandidateRow};
pub use session_history::SessionFile;
pub use space::available_space;

const ARCHIVE: &str = "archive.db";
const INDEX: &str = "index.db";
const SETTINGS: &str = "settings.db";
const LOCK: &str = "writer.lock";
/// A write-ahead log keeps the largest size it reached until it is truncated, so after one large
/// transaction (the first import, an index rebuild, purging an excluded directory) it would hold
/// that space on the user's disk for as long as Catch runs. SQLite trims it back to this whenever
/// a checkpoint lets the log start over. 64 MiB is far above the 4 MiB at which SQLite checkpoints
/// on its own, so ordinary syncs reuse the file rather than shrink and regrow it.
const JOURNAL_SIZE_LIMIT: i64 = 64 << 20;

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("invalid or conflicting input receipt")]
    InvalidInputReceipt,
    #[error("another Catch process is writing to {0} (the desktop app or `catch sync`)")]
    Locked(PathBuf),
    #[error("{path} was written by a newer version of Catch (migration {migration}); update Catch")]
    NewerSchema { path: PathBuf, migration: String },
    #[error(
        "migration {migration}.sql differs from the recorded SQL in {path}; restore the recorded SQL, put changes in a new migration, then restart Catch"
    )]
    MigrationChanged { path: PathBuf, migration: String },
    #[error("{0} needs an upgrade that only a writer performs; open Catch or run `catch sync`")]
    OlderSchema(PathBuf),
    #[error("no Catch data at {0} yet; open Catch or run `catch sync`")]
    Missing(PathBuf),
    #[error(
        "database {path} is damaged or missing; recover it from Catch's automatic backups in the app, or stop Catch and restore it from a backup of your own; do not delete archive.db or settings.db"
    )]
    Damaged { path: PathBuf },
    #[error(
        "no backup in {0} passes a check; stop Catch and restore the damaged database from a backup of your own; do not delete archive.db or settings.db"
    )]
    NoBackup(PathBuf),
    #[error(
        "recovering Catch's data would no longer do what was offered; review the new offer and choose again"
    )]
    RecoveryChanged,
    #[error("Catch could not reopen its index after recovery; quit and reopen Catch to retry")]
    RestartRequired,
    #[error("Catch could not finish index recovery: {0}")]
    RecoveryBlocked(#[source] Box<StoreError>),
    #[error("stored data is unreadable: {0}")]
    Corrupt(String),
    #[error(transparent)]
    Sqlite(#[from] rusqlite::Error),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

pub type Result<T> = std::result::Result<T, StoreError>;

impl From<&StoreError> for catch_domain::StoreFailure {
    fn from(error: &StoreError) -> Self {
        let display_path = |path: &Path| path.to_string_lossy().into_owned();
        match error {
            StoreError::InvalidInputReceipt => Self::System { detail: catch_domain::SystemText::of(error) },
            StoreError::Locked(path) => Self::Locked { path: display_path(path) },
            StoreError::NewerSchema { path, migration } => {
                Self::NewerSchema { path: display_path(path), migration: migration.clone() }
            }
            StoreError::MigrationChanged { path, migration } => {
                Self::MigrationChanged { path: display_path(path), migration: migration.clone() }
            }
            StoreError::OlderSchema(path) => Self::OlderSchema { path: display_path(path) },
            StoreError::Missing(path) => Self::Missing { path: display_path(path) },
            StoreError::Damaged { path } => Self::Damaged { path: display_path(path) },
            StoreError::NoBackup(path) => Self::NoBackup { path: display_path(path) },
            StoreError::RecoveryChanged => Self::RecoveryChanged,
            StoreError::RestartRequired => Self::RestartRequired,
            StoreError::RecoveryBlocked(cause) => {
                Self::RecoveryBlocked { cause: Box::new(cause.as_ref().into()) }
            }
            StoreError::Corrupt(detail) => Self::Corrupt { detail: detail.clone() },
            error if error.is_disk_full() => Self::DiskFull { detail: catch_domain::SystemText::of(error) },
            StoreError::Io(error) => Self::System { detail: catch_domain::SystemText::of(error) },
            StoreError::Sqlite(rusqlite::Error::SqliteFailure(failure, _))
                if matches!(
                    failure.code,
                    rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked
                ) =>
            {
                Self::Busy
            }
            StoreError::Sqlite(error) => Self::System { detail: catch_domain::SystemText::of(error) },
        }
    }
}

impl From<&StoreError> for catch_domain::SyncFailure {
    fn from(error: &StoreError) -> Self {
        Self::Store { reason: error.into() }
    }
}

impl StoreError {
    /// A fixed label for the kind of error, such as `damaged`, `sqlite_disk_full` or
    /// `io_permission_denied`, for anonymous diagnostics (ADR-0009). It never carries a path or
    /// message: it is made from enum variants alone.
    pub fn label(&self) -> String {
        match self {
            Self::InvalidInputReceipt => "invalid_input_receipt".into(),
            Self::Locked(_) => "locked".into(),
            Self::NewerSchema { .. } => "newer_schema".into(),
            Self::MigrationChanged { .. } => "migration_changed".into(),
            Self::OlderSchema(_) => "older_schema".into(),
            Self::Missing(_) => "missing".into(),
            Self::Damaged { .. } => "damaged".into(),
            Self::NoBackup(_) => "no_backup".into(),
            Self::RecoveryChanged => "recovery_changed".into(),
            Self::RestartRequired => "restart_required".into(),
            Self::RecoveryBlocked(inner) => format!("recovery_blocked_{}", inner.label()),
            Self::Corrupt(_) => "corrupt".into(),
            Self::Sqlite(rusqlite::Error::SqliteFailure(failure, _)) => {
                format!("sqlite_{}", snake_case(&format!("{:?}", failure.code)))
            }
            Self::Sqlite(_) => "sqlite".into(),
            Self::Io(error) => format!("io_{}", snake_case(&format!("{:?}", error.kind()))),
        }
    }

    /// Only an update, a restore or a restart clears it: the writer that met it stops writing,
    /// since every later attempt with the same writer fails the same way.
    pub fn is_terminal(&self) -> bool {
        matches!(
            self,
            Self::Damaged { .. }
                | Self::RestartRequired
                | Self::NewerSchema { .. }
                | Self::MigrationChanged { .. }
        )
    }

    /// The disk holding the data has no space left, as SQLite or the OS reports it. The OS kind
    /// covers ENOSPC and Windows' ERROR_DISK_FULL and ERROR_HANDLE_DISK_FULL; a quota the user ran
    /// over is a different condition and is not this.
    pub fn is_disk_full(&self) -> bool {
        match self {
            Self::Sqlite(rusqlite::Error::SqliteFailure(error, _)) => {
                error.code == rusqlite::ErrorCode::DiskFull
            }
            Self::Io(error) => error.kind() == std::io::ErrorKind::StorageFull,
            _ => false,
        }
    }

    /// A short retry can help contention or temporary IO; schema/data errors need intervention.
    pub fn retryable(&self) -> bool {
        use rusqlite::ErrorCode;
        use std::io::ErrorKind;
        match self {
            Self::Locked(_) | Self::OlderSchema(_) => true,
            Self::Sqlite(rusqlite::Error::SqliteFailure(error, _)) => matches!(
                error.code,
                ErrorCode::DatabaseBusy
                    | ErrorCode::DatabaseLocked
                    | ErrorCode::SystemIoFailure
                    | ErrorCode::DiskFull
                    | ErrorCode::CannotOpen
                    | ErrorCode::OutOfMemory
                    | ErrorCode::OperationInterrupted
                    | ErrorCode::PermissionDenied
            ),
            Self::Io(error) => matches!(
                error.kind(),
                ErrorKind::Interrupted
                    | ErrorKind::WouldBlock
                    | ErrorKind::TimedOut
                    | ErrorKind::PermissionDenied
                    | ErrorKind::NotFound
                    | ErrorKind::StorageFull
                    | ErrorKind::OutOfMemory
            ),
            _ => false,
        }
    }
}

/// Read access, safe while another process writes.
#[derive(Debug)]
pub struct Reader {
    conn: Connection,
}

impl Reader {
    pub fn open(dir: &Path) -> Result<Self> {
        let archive = dir.join(ARCHIVE);
        if !archive.exists() {
            return Err(StoreError::Missing(dir.to_path_buf()));
        }
        // Data written before settings.db existed gets it from the next writer.
        if !dir.join(SETTINGS).exists() {
            return Err(StoreError::OlderSchema(dir.to_path_buf()));
        }
        let flags =
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        let conn = Connection::open_with_flags(&archive, flags)?;
        attach(&conn, dir)?;
        schema::check_current(&conn, dir)?;
        Ok(Self { conn })
    }
}

/// The one writer. Holding it holds the OS lock on `writer.lock`; the lock is released when the
/// writer is dropped or the process exits, so a crash never leaves it held.
#[derive(Debug)]
pub struct Writer {
    reader: Reader,
    _lock: File,
    data_dir: PathBuf,
}

impl Writer {
    pub fn open(dir: &Path) -> Result<Self> {
        std::fs::create_dir_all(dir)?;
        let lock = OpenOptions::new().create(true).truncate(false).write(true).open(dir.join(LOCK))?;
        match lock.try_lock() {
            Ok(()) => {}
            Err(std::fs::TryLockError::WouldBlock) => return Err(StoreError::Locked(dir.to_path_buf())),
            Err(std::fs::TryLockError::Error(err)) => return Err(err.into()),
        }
        let databases = [
            (dir.join(ARCHIVE), schema::Db::Archive),
            (dir.join(INDEX), schema::Db::Index),
            (dir.join(SETTINGS), schema::Db::Settings),
        ];
        let initialization = recovery::prepare(dir)?;
        for (path, db) in &databases {
            schema::migrate(path, *db)?;
        }
        initialization.complete()?;
        let conn = Connection::open(dir.join(ARCHIVE))?;
        attach(&conn, dir)?;
        conn.execute_batch(&format!(
            "PRAGMA main.secure_delete = ON; PRAGMA idx.secure_delete = ON;
             PRAGMA main.synchronous = NORMAL; PRAGMA idx.synchronous = NORMAL;
             PRAGMA main.journal_size_limit = {JOURNAL_SIZE_LIMIT};
             PRAGMA idx.journal_size_limit = {JOURNAL_SIZE_LIMIT};
             PRAGMA settings.journal_size_limit = {JOURNAL_SIZE_LIMIT};"
        ))?;
        let mut writer = Self { reader: Reader { conn }, _lock: lock, data_dir: dir.to_owned() };
        if let Err(error) = writer.settle_first_run() {
            if !writer.recover_index(&error)? {
                return Err(error);
            }
            writer.settle_first_run()?;
        }
        Ok(writer)
    }

    /// The data directory whose lock this writer holds.
    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    /// Queries see this writer's own changes.
    pub fn reader(&self) -> &Reader {
        &self.reader
    }

    /// How many rows this writer inserted, updated or deleted since it opened, in every database;
    /// comparing two counts says whether anything was written between them.
    pub fn total_changes(&self) -> u64 {
        self.conn().total_changes()
    }

    fn conn(&self) -> &Connection {
        &self.reader.conn
    }

    fn conn_mut(&mut self) -> &mut Connection {
        &mut self.reader.conn
    }
}

/// Attaches the index as `idx` and the settings as `settings` to a connection on the archive.
fn attach(conn: &Connection, dir: &Path) -> Result<()> {
    for (file, schema) in [(INDEX, "idx"), (SETTINGS, "settings")] {
        let path = dir.join(file);
        let path =
            path.to_str().ok_or_else(|| StoreError::Corrupt("data directory path is not UTF-8".into()))?;
        conn.execute(&format!("ATTACH DATABASE ?1 AS {schema}"), [path])?;
    }
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    Ok(())
}

/// `PermissionDenied` → `permission_denied`, for the Debug name of a closed enum variant.
fn snake_case(name: &str) -> String {
    let mut out = String::new();
    for (index, char) in name.chars().enumerate() {
        if char.is_ascii_uppercase() && index > 0 {
            out.push('_');
        }
        out.push(char.to_ascii_lowercase());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extended_busy_and_locked_codes_are_busy_too() {
        for code in [
            rusqlite::ffi::SQLITE_BUSY,
            rusqlite::ffi::SQLITE_LOCKED,
            rusqlite::ffi::SQLITE_BUSY_SNAPSHOT,
            rusqlite::ffi::SQLITE_LOCKED_SHAREDCACHE,
        ] {
            let error = StoreError::Sqlite(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(code),
                Some("database is locked".into()),
            ));
            assert_eq!(catch_domain::StoreFailure::from(&error), catch_domain::StoreFailure::Busy);
            assert!(error.retryable());
            assert!(!error.is_terminal());
        }
    }

    #[test]
    fn a_second_writer_is_refused_until_the_first_is_dropped() {
        let dir = tempfile::tempdir().unwrap();
        let first = Writer::open(dir.path()).unwrap();
        assert!(matches!(Writer::open(dir.path()), Err(StoreError::Locked(_))));
        let reader = Reader::open(dir.path()).unwrap();
        drop(first);
        drop(reader);
        Writer::open(dir.path()).unwrap();
    }

    #[test]
    fn a_busy_database_is_told_apart_from_other_sqlite_failures() {
        let failure = |code| {
            let error = rusqlite::ffi::Error { code, extended_code: 0 };
            catch_domain::StoreFailure::from(&StoreError::Sqlite(rusqlite::Error::SqliteFailure(error, None)))
        };
        assert_eq!(failure(rusqlite::ErrorCode::DatabaseBusy), catch_domain::StoreFailure::Busy);
        assert_eq!(failure(rusqlite::ErrorCode::DatabaseLocked), catch_domain::StoreFailure::Busy);
        assert!(matches!(
            failure(rusqlite::ErrorCode::SystemIoFailure),
            catch_domain::StoreFailure::System { .. }
        ));
    }

    #[test]
    fn a_full_disk_is_its_own_failure_with_the_system_words_kept() {
        let sqlite = StoreError::Sqlite(rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_FULL),
            None,
        ));
        // ENOSPC on macOS and Linux; ERROR_DISK_FULL and ERROR_HANDLE_DISK_FULL on Windows.
        let os_codes: &[i32] = if cfg!(windows) { &[112, 39] } else { &[28] };
        let os = os_codes.iter().map(|code| StoreError::Io(std::io::Error::from_raw_os_error(*code)));
        let recovery =
            StoreError::RecoveryBlocked(Box::new(StoreError::Io(std::io::ErrorKind::StorageFull.into())));
        for error in [sqlite].into_iter().chain(os) {
            let words = error.to_string();
            assert_eq!(
                catch_domain::StoreFailure::from(&error),
                catch_domain::StoreFailure::DiskFull { detail: catch_domain::SystemText::verbatim(words) },
                "{error:?}"
            );
            assert!(error.is_disk_full());
            assert!(error.retryable(), "trying again helps once space is freed");
        }
        assert!(matches!(
            catch_domain::StoreFailure::from(&recovery),
            catch_domain::StoreFailure::RecoveryBlocked { cause } if matches!(*cause, catch_domain::StoreFailure::DiskFull { .. })
        ));
    }

    #[test]
    fn a_log_grown_by_a_large_transaction_shrinks_once_it_starts_over() {
        let dir = tempfile::tempdir().unwrap();
        let writer = Writer::open(dir.path()).unwrap();
        let large = JOURNAL_SIZE_LIMIT + (8 << 20);
        writer
            .conn()
            .execute_batch(&format!(
                "CREATE TABLE log_probe (data BLOB);
                 INSERT INTO log_probe VALUES (zeroblob({large}));
                 PRAGMA wal_checkpoint(PASSIVE);
                 INSERT INTO log_probe VALUES (1);"
            ))
            .unwrap();
        let log = std::fs::metadata(dir.path().join(format!("{ARCHIVE}-wal"))).unwrap().len();
        assert!(log <= JOURNAL_SIZE_LIMIT as u64, "{log} bytes of log left");
        // The index and the settings are written through the same connection and limited alike.
        for schema in ["idx", "settings"] {
            let limit: i64 = writer
                .conn()
                .query_row(&format!("PRAGMA {schema}.journal_size_limit"), [], |row| row.get(0))
                .unwrap();
            assert_eq!(limit, JOURNAL_SIZE_LIMIT, "{schema}");
        }
    }

    #[test]
    fn a_reader_needs_existing_data() {
        let dir = tempfile::tempdir().unwrap();
        assert!(matches!(Reader::open(dir.path()), Err(StoreError::Missing(_))));
    }
}

mod markdown_tools;
pub use markdown_tools::{MarkdownSession, RecordedTool};
