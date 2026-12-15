//! Copies of the authoritative databases (ADR-0008). Agents delete old session files (Claude Code
//! after 30 days by default), so `archive.db` is often the only copy of a conversation, and
//! `settings.db` holds what the user decided. Recovering damaged data from them is `recover`.

use std::fs::{self, File};
use std::io::ErrorKind;
use std::path::Path;

use catch_domain::Millis;

use crate::{ARCHIVE, Result, SETTINGS, StoreError, Writer, recovery, repair, schema};

pub(crate) const BACKUPS: &str = "backups";
pub(crate) const DAMAGED: &str = "damaged";
const PARTIAL: &str = ".partial-";
/// Marks a backup whose archive holds a block that cannot be decoded, as the live archive did.
const UNREADABLE: &str = "unreadable-blocks";
/// The newest backup, and the one before it in case damage reached the newest unnoticed.
const KEEP: usize = 2;
/// A new backup is due once the newest is a day old.
pub const BACKUP_INTERVAL: Millis = 24 * 60 * 60 * 1000;
/// The room a backup leaves on the data's volume beyond its copy, at the least: the agents keep
/// writing their own session files there, which a backup must never stop, and the system needs
/// some to keep working. A tenth of the copy is left when that is more, for the temporary files
/// SQLite's sorter may write while `VACUUM INTO` rebuilds the indexes.
const MIN_MARGIN: u64 = 1 << 30;
pub(crate) const AUTHORITATIVE: [(&str, schema::Db); 2] =
    [(ARCHIVE, schema::Db::Archive), (SETTINGS, schema::Db::Settings)];

/// What [`Writer::back_up_if_due`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BackupRun {
    /// The newest backup is less than [`BACKUP_INTERVAL`] old.
    NotDue,
    Written(Backup),
    /// The volume holding the data had `available` bytes left, less than the `needed` a copy and
    /// its margin take, so nothing was copied.
    LowSpace {
        available: u64,
        needed: u64,
    },
}

/// A backup [`Writer::back_up_if_due`] wrote.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Backup {
    pub at: Millis,
    /// False when the archive holds a block that cannot be decoded. The backup is kept all the
    /// same, so newer conversations have one, and the newest backup without such a block is kept
    /// beside it whatever its age.
    pub blocks_readable: bool,
}

impl Writer {
    /// Writes a backup of the archive and the settings when the newest is older than
    /// [`BACKUP_INTERVAL`] and the data's volume has room for it, as `available` reads the bytes
    /// left on the volume holding a directory; keeps the newest [`KEEP`] and the newest whose
    /// archive blocks all decode.
    pub fn back_up_if_due(
        &self,
        now: Millis,
        available: impl FnOnce(&Path) -> std::io::Result<u64>,
    ) -> Result<BackupRun> {
        if self.reader().collection_paused()? {
            return Ok(BackupRun::NotDue);
        }
        let dir = self.data_dir.join(BACKUPS);
        let backups = complete(&dir)?;
        if backups.iter().any(|&at| at <= now && now - at < BACKUP_INTERVAL) {
            return Ok(BackupRun::NotDue);
        }
        fs::create_dir_all(&dir)?;
        remove_partial(&dir)?;
        // A full volume would also stop the agents writing their own session files. Checked before
        // a future-dated backup goes, so a skipped run never leaves fewer backups than it found.
        let (available, needed) = (available(&self.data_dir)?, self.room_needed()?);
        if available < needed {
            return Ok(BackupRun::LowSpace { available, needed });
        }
        // After the clock was set back, a backup dated later would stay the newest forever and
        // every new one would be pruned as the oldest.
        for at in backups.iter().filter(|&&at| at > now) {
            fs::remove_dir_all(dir.join(at.to_string()))?;
        }
        let staged = dir.join(format!("{PARTIAL}{now}"));
        let written = self.write_backup(&staged).and_then(|blocks_readable| {
            fs::rename(&staged, dir.join(now.to_string()))?;
            sync_dir(&dir)?;
            Ok(blocks_readable)
        });
        let blocks_readable = match written {
            Ok(blocks_readable) => blocks_readable,
            Err(error) => {
                let _ = fs::remove_dir_all(&staged);
                return Err(error);
            }
        };
        let mut kept = complete(&dir)?;
        kept.sort_unstable_by(|a, b| b.cmp(a));
        // A block that cannot be decoded stays in every later backup until the archive is
        // restored, so the newest backup without one is the only copy of that conversation.
        let newest_readable =
            kept.iter().copied().find(|at| !dir.join(at.to_string()).join(UNREADABLE).exists());
        for at in kept.iter().skip(KEEP).filter(|&&at| Some(at) != newest_readable) {
            fs::remove_dir_all(dir.join(at.to_string()))?;
        }
        Ok(BackupRun::Written(Backup { at: now, blocks_readable }))
    }

    /// The bytes a backup takes and the margin it leaves: a copy is at most each authoritative
    /// database with the log it has not yet checkpointed.
    fn room_needed(&self) -> Result<u64> {
        let mut copy: u64 = 0;
        for (file, _) in AUTHORITATIVE {
            for path in [self.data_dir.join(file), self.data_dir.join(format!("{file}-wal"))] {
                copy += match fs::metadata(&path) {
                    Ok(metadata) => metadata.len(),
                    Err(error) if error.kind() == ErrorKind::NotFound => 0,
                    Err(error) => return Err(error.into()),
                };
            }
        }
        Ok(copy + MIN_MARGIN.max(copy / 10))
    }

    /// Returns whether every archive block in the copy decodes.
    fn write_backup(&self, staged: &Path) -> Result<bool> {
        fs::create_dir(staged)?;
        for (file, schema, db) in
            [(ARCHIVE, "main", schema::Db::Archive), (SETTINGS, "settings", schema::Db::Settings)]
        {
            let path = staged.join(file);
            let target = path
                .to_str()
                .ok_or_else(|| StoreError::Corrupt("data directory path is not UTF-8".into()))?;
            // VACUUM INTO reads every row of one consistent snapshot, so a page SQLite cannot read
            // fails the backup instead of being copied into it.
            self.conn().execute(&format!("VACUUM {schema} INTO ?1"), [target])?;
            // A copy that fails its check failed to be written; the live database is not at fault.
            recovery::inspect(&path, db, true).map_err(|error| match error {
                StoreError::Damaged { .. } => {
                    StoreError::Corrupt(format!("the backup copy of {file} failed its check"))
                }
                error => error,
            })?;
        }
        // VACUUM INTO copies a block Catch cannot decode as it is: the live archive holds it, and
        // no sync reads the blocks of conversations already indexed. The backup is still worth
        // keeping for every other conversation; it is marked, so pruning keeps a readable one.
        if repair::unreadable_blocks(&staged.join(ARCHIVE))?.is_empty() {
            return Ok(true);
        }
        fs::write(staged.join(UNREADABLE), b"")?;
        Ok(false)
    }

    /// Removes every backup before the exclusion list changes: a backup could otherwise restore an
    /// exclusion list the user changed, and after an exclusion it would keep the excluded content
    /// (NFR-09). A crash after this and before the change leaves no backup, never a stale one; the
    /// next sync writes a new one.
    pub(crate) fn discard_backups(&self) -> Result<()> {
        inspect_copies(&self.data_dir.join(BACKUPS), true).map(drop)
    }

    /// Also removes the damaged databases restores kept, before an exclusion deletes a directory's
    /// conversations: they still hold them and cannot be purged. The confirmation tells the user
    /// first ([`damaged_copies_kept`]). A copy that cannot be removed fails the exclusion.
    pub(crate) fn discard_backups_and_damaged(&self) -> Result<()> {
        self.discard_backups()?;
        inspect_copies(&self.data_dir.join(DAMAGED), true).map(drop)
    }
}

/// When the newest complete backup in `data_dir` was written.
pub fn newest_backup(data_dir: &Path) -> Result<Option<Millis>> {
    Ok(complete(&data_dir.join(BACKUPS))?.into_iter().max())
}

/// Whether restores kept damaged databases in `data_dir`, which excluding a directory deletes.
pub fn damaged_copies_kept(data_dir: &Path) -> Result<bool> {
    match fs::read_dir(data_dir.join(DAMAGED)) {
        Ok(mut entries) => Ok(entries.next().is_some()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.into()),
    }
}

/// Whether a restore can repair damage reported for `path`: the archive or the settings.
pub fn backup_restores(path: &Path) -> bool {
    path.file_name().is_some_and(|name| AUTHORITATIVE.iter().any(|(file, _)| name == *file))
}

/// Backups that were completed: a directory named by its time, holding both databases.
pub(crate) fn complete(dir: &Path) -> Result<Vec<Millis>> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.into()),
    };
    let mut found = Vec::new();
    for entry in entries {
        let entry = entry?;
        let Some(at) = entry
            .file_name()
            .to_str()
            .filter(|name| name.bytes().all(|b| b.is_ascii_digit()))
            .and_then(|name| name.parse().ok())
        else {
            continue;
        };
        if AUTHORITATIVE.iter().all(|(file, _)| entry.path().join(file).is_file()) {
            found.push(at);
        }
    }
    Ok(found)
}

/// A backup a crash interrupted is never complete; it is removed before the next one.
fn remove_partial(dir: &Path) -> Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if entry.file_name().to_str().is_some_and(|name| name.starts_with(PARTIAL)) {
            fs::remove_dir_all(entry.path())?;
        }
    }
    Ok(())
}

// Visit only the names written by backup and recovery, including copies kept under damaged/.
pub(crate) fn inspect_copies(path: &Path, remove: bool) -> Result<(u32, u64)> {
    match fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => (),
        Ok(_) => return Err(std::io::Error::other("backup directory replaced").into()),
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok((0, 0)),
        Err(e) => return Err(e.into()),
    }
    let damaged = path.ends_with(DAMAGED);
    let mut count = 0;
    let mut bytes = 0;
    for entry in fs::read_dir(path)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let stamp = name.strip_prefix(PARTIAL).unwrap_or(name);
        if stamp.parse::<Millis>().is_err() || !stamp.bytes().all(|c| c.is_ascii_digit()) {
            continue;
        }
        if !entry.file_type()?.is_dir() {
            return Err(std::io::Error::other("backup replaced").into());
        }
        let mut found = false;
        for child in fs::read_dir(entry.path())? {
            let item = child?;
            let file = item.file_name();
            if damaged && file == BACKUPS {
                let (n, size) = inspect_copies(&item.path(), remove)?;
                found |= n != 0;
                bytes += size;
                continue;
            }
            let known = AUTHORITATIVE.iter().any(|(db, _)| {
                ["", "-wal", "-shm", "-journal"].iter().any(|ext| file == format!("{db}{ext}").as_str())
            });
            if !known && file != UNREADABLE {
                continue;
            }
            if !item.file_type()?.is_file() {
                return Err(std::io::Error::other("backup file replaced").into());
            }
            found = true;
            bytes += item.metadata()?.len();
            if remove {
                remove_if_present(&item.path())?;
            }
        }
        count += u32::from(found);
        if remove {
            remove_empty(&entry.path())?;
        }
    }
    if remove {
        remove_empty(path)?;
    }
    Ok((count, bytes))
}

fn remove_empty(path: &Path) -> Result<()> {
    match fs::remove_dir(path) {
        Err(e) if !matches!(e.kind(), ErrorKind::NotFound | ErrorKind::DirectoryNotEmpty) => Err(e.into()),
        _ => Ok(()),
    }
}

pub(crate) fn remove_if_present(path: &Path) -> Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(error.into()),
        _ => Ok(()),
    }
}

pub(crate) fn move_if_present(from: &Path, to: &Path) -> Result<()> {
    match fs::rename(from, to) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(error.into()),
        _ => Ok(()),
    }
}

/// Makes renames in `dir` durable; Windows has no directory handle to sync.
pub(crate) fn sync_dir(dir: &Path) -> Result<()> {
    #[cfg(unix)]
    File::open(dir)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests;
