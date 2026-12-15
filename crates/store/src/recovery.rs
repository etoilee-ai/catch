//! Only the rebuildable index may be reset. Check the authoritative files before any writes.

use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, ErrorCode, OpenFlags, config::DbConfig};

use crate::{ARCHIVE, INDEX, Result, SETTINGS, StoreError, Writer, schema};

mod initialization;
use initialization::{Initialization, Phase};

/// A reader reports typed evidence; only the lock-holding writer performs recovery.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RecoveryRequest {
    CheckDatabases,
    Damaged { path: PathBuf },
}

impl RecoveryRequest {
    pub fn from_error(mut error: &(dyn std::error::Error + 'static)) -> Option<Self> {
        loop {
            if let Some(error) = error.downcast_ref::<StoreError>() {
                return match error {
                    StoreError::Damaged { path } => Some(Self::Damaged { path: path.clone() }),
                    StoreError::RecoveryBlocked(_) => Some(Self::CheckDatabases),
                    error if corruption(error) => Some(Self::CheckDatabases),
                    _ => None,
                };
            }
            error = error.source()?;
        }
    }

    /// A known authoritative failure must never be replaced by a less specific scan request.
    pub fn merge_into(self, pending: &mut Option<Self>) {
        if !matches!(pending, Some(Self::Damaged { .. })) {
            *pending = Some(self);
        }
    }
}

pub(crate) fn corruption(error: &StoreError) -> bool {
    matches!(error, StoreError::Damaged { .. })
        || matches!(error, StoreError::Sqlite(rusqlite::Error::SqliteFailure(error, _))
            if matches!(error.code, ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase))
}

pub(crate) fn inspect(path: &Path, db: schema::Db, deep: bool) -> Result<()> {
    if !path.try_exists()? {
        return Ok(());
    }
    if std::fs::metadata(path)?.len() == 0 {
        return Err(StoreError::Damaged { path: path.to_owned() });
    }
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    schema::check_compatible(&conn, path, db)?;
    #[cfg(debug_assertions)]
    schema::check_applied_sql(path, db)?;
    if deep {
        let result: String = conn.query_row("PRAGMA quick_check(1)", [], |row| row.get(0))?;
        if result != "ok" {
            return Err(StoreError::Damaged { path: path.to_owned() });
        }
    }
    Ok(())
}

/// Called under the writer lock, before migrations can change any of the files.
pub(crate) fn prepare(dir: &Path) -> Result<Initialization> {
    let (initialization, damaged) = preflight(dir, false)?;
    if damaged {
        // Only a confirmed fault pays for scanning the complete databases. The authoritative
        // files must pass this deeper check before any destructive index recovery.
        preflight(dir, true)?;
        reset_index(&dir.join(INDEX), Duration::from_secs(5))?;
    }
    Ok(initialization)
}

fn preflight(dir: &Path, deep: bool) -> Result<(Initialization, bool)> {
    let mut initialization = Initialization::read(dir)?;
    // SQLite can leave an empty file if the very first open stops before the first migration.
    // Only this empty, standalone file is safe to initialize; a WAL may hold committed history.
    let archive = dir.join(ARCHIVE);
    if initialization.untracked()
        && (!archive.try_exists()?
            || (std::fs::metadata(&archive)?.is_file() && std::fs::metadata(&archive)?.len() == 0))
        && no_companion_files(dir)?
    {
        initialization.start(Phase::Fresh)?;
        return Ok((initialization, false));
    }

    for (file, db) in [(ARCHIVE, schema::Db::Archive), (SETTINGS, schema::Db::Settings)] {
        let path = dir.join(file);
        if initialization.permits_empty(file) && (!path.try_exists()? || std::fs::metadata(&path)?.len() == 0)
        {
            continue;
        }
        inspect(&path, db, deep)
            .map_err(|error| if corruption(&error) { StoreError::Damaged { path } } else { error })?;
    }
    let index = dir.join(INDEX);
    let damaged = match inspect(&index, schema::Db::Index, deep) {
        Ok(()) => false,
        Err(error) if corruption(&error) => true,
        Err(error) => return Err(error),
    };
    let archive = dir.join(ARCHIVE);
    let settings = dir.join(SETTINGS);
    if !archive.try_exists()?
        && !initialization.permits_empty(ARCHIVE)
        && (index.try_exists()?
            || settings.try_exists()?
            || !initialization.untracked()
            || !no_companion_files(dir)?)
    {
        return Err(StoreError::Damaged { path: archive });
    }
    if archive.try_exists()? && !settings.try_exists()? && !initialization.permits_empty(SETTINGS) {
        let conn = Connection::open_with_flags(&archive, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        if schema::requires_settings(&conn)? {
            return Err(StoreError::Damaged { path: settings });
        }
        initialization.start(Phase::Settings)?;
    }
    Ok((initialization, damaged))
}

impl Writer {
    /// A physical SQLite error discovered during ordinary work triggers a complete check.
    /// Only confirmed index damage is repaired; generic SQL/IO errors never authorize a reset.
    pub fn recover_index(&mut self, error: &StoreError) -> Result<bool> {
        if !matches!(error, StoreError::Sqlite(_)) || !corruption(error) {
            return Ok(false);
        }
        self.recover_from_reader(&RecoveryRequest::CheckDatabases).map_err(|error| {
            if error.is_terminal() { error } else { StoreError::RecoveryBlocked(Box::new(error)) }
        })
    }

    pub fn recover_from_reader(&mut self, request: &RecoveryRequest) -> Result<bool> {
        if let RecoveryRequest::Damaged { path } = request {
            return Err(StoreError::Damaged { path: path.clone() });
        }
        let dir = self.data_dir.clone();
        let (_, damaged) = preflight(&dir, true)?;
        if !damaged {
            return Ok(false);
        }
        self.reader.conn.execute_batch("DETACH DATABASE idx")?;
        let result = reset_index(&dir.join(INDEX), Duration::from_secs(5))
            .and_then(|()| schema::migrate(&dir.join(INDEX), schema::Db::Index));
        // Even BUSY must restore the attached index before this writer can be used again.
        // If attachment itself fails, the engine stops and drops this writer explicitly.
        self.reattach_index(&dir)?;
        result?;
        Ok(true)
    }

    fn reattach_index(&mut self, dir: &Path) -> Result<()> {
        let path = dir.join(INDEX);
        let attached = self
            .reader
            .conn
            .execute("ATTACH DATABASE ?1 AS idx", [path.to_string_lossy().as_ref()])
            .and_then(|_| {
                self.reader
                    .conn
                    .execute_batch("PRAGMA idx.secure_delete = ON; PRAGMA idx.synchronous = NORMAL;")
            });
        attached.map_err(|_| StoreError::RestartRequired)?;
        // Reset can commit before a disk/IO error interrupts migration. A successfully attached
        // empty index still needs reopening/migrating, not repeated queries against missing tables.
        schema::check_current(&self.reader.conn, dir).map_err(|_| StoreError::RestartRequired)
    }
}

fn no_companion_files(dir: &Path) -> Result<bool> {
    for file in [ARCHIVE, INDEX, SETTINGS] {
        if file != ARCHIVE && dir.join(file).try_exists()? {
            return Ok(false);
        }
        for suffix in ["-wal", "-shm", "-journal"] {
            if dir.join(format!("{file}{suffix}")).try_exists()? {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

fn reset_index(path: &Path, timeout: Duration) -> Result<()> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    conn.busy_timeout(timeout)?;
    // Read the schema first so SQLite preserves WAL mode when it can identify the header. A
    // corrupt schema is precisely why this connection is being reset; its error is expected.
    let _ = conn.prepare("SELECT name FROM sqlite_schema");
    conn.pragma_update(None, "locking_mode", "EXCLUSIVE")?;
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_RESET_DATABASE, true)?;
    let result = conn.execute_batch("VACUUM");
    conn.set_db_config(DbConfig::SQLITE_DBCONFIG_RESET_DATABASE, false)?;
    result?;
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests;
