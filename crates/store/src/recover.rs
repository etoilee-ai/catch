//! Recovering damaged authoritative data once the user agrees (ADR-0008). An archive whose damage
//! is blocks that cannot be decoded is repaired block by block from the backups and keeps
//! everything newer. A database SQLite cannot read goes back to the newest backup that passes a
//! check, and that copy's unreadable blocks are then repaired the same way. The user is shown what
//! a recovery will do first, and it runs only while that is still what it would do.

use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};

use catch_domain::Millis;
use rusqlite::{Connection, OpenFlags, OptionalExtension};

use crate::backup::{
    AUTHORITATIVE, BACKUPS, DAMAGED, complete, move_if_present, remove_if_present, sync_dir,
};
use crate::repair::{self, Copies, Unreadable};
use crate::{ARCHIVE, INDEX, LOCK, Result, StoreError, recovery, schema};

const STAGED: &str = "restoring";
const COMPANIONS: [&str; 3] = ["-wal", "-shm", "-journal"];

/// What recovering the damaged data would do, shown to the user before it runs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Recovery {
    /// The backup the damaged databases go back to; `None` when only the archive's unreadable
    /// blocks are replaced from backups and everything else stays as it is.
    pub restore: Option<Millis>,
    /// The files with a block that no backup holds readable. What the archive holds of each is
    /// dropped, and the next sync reads the file again from its start if the agent still keeps it.
    pub dropped: Vec<DroppedFile>,
}

/// A file a recovery drops, with the conversation it belongs to when the index knows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DroppedFile {
    pub agent: String,
    pub path: String,
    pub session_id: Option<String>,
    /// The conversation's first prompt, which is its title.
    pub first_prompt: Option<String>,
}

/// What [`recover`] did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Recovered {
    /// The authoritative files replaced from the backup; empty for a repair in place.
    pub files: Vec<&'static str>,
    /// Where the replaced files were moved. Nothing a recovery replaces is deleted.
    pub kept: Option<PathBuf>,
    /// How many blocks were copied back from backups.
    pub repaired: usize,
    /// How many files were dropped to be read again.
    pub dropped: usize,
}

struct Plan {
    offer: Recovery,
    /// The backup, its directory and the files taken from it before any block is repaired.
    restore: Option<(Millis, PathBuf, Vec<&'static str>)>,
    repairs: Vec<(Unreadable, PathBuf)>,
    drops: Vec<i64>,
}

/// What [`recover`] would do about damage reported in `reported`, or `None` when a database SQLite
/// cannot read has no backup to go back to. It reads the archive and every usable backup in full,
/// so it is asked only once damage stopped the writer.
pub fn recovery_offer(data_dir: &Path, reported: &Path) -> Result<Option<Recovery>> {
    Ok(plan(data_dir, reported)?.map(|plan| plan.offer))
}

/// The backup a restore goes back to: the newest whose databases pass a check and are not newer
/// than this program's schema.
pub fn restorable_backup(data_dir: &Path) -> Result<Option<Millis>> {
    Ok(usable_backups(data_dir)?.into_iter().next().map(|(at, _)| at))
}

/// Runs the recovery the user agreed to, `offered`, for damage reported in `reported`: replaces the
/// databases SQLite cannot read from the backup, then repairs the archive's unreadable blocks. A
/// restore or block replacement removes the index so replay also reapplies current archive
/// redaction to older backup bodies. Takes the writer lock, so no writer may be open.
pub fn recover(data_dir: &Path, reported: &Path, offered: &Recovery, now: Millis) -> Result<Recovered> {
    let lock = OpenOptions::new().create(true).truncate(false).write(true).open(data_dir.join(LOCK))?;
    match lock.try_lock() {
        Ok(()) => {}
        Err(fs::TryLockError::WouldBlock) => return Err(StoreError::Locked(data_dir.to_path_buf())),
        Err(fs::TryLockError::Error(error)) => return Err(error.into()),
    }
    let plan = plan(data_dir, reported)?.ok_or_else(|| StoreError::NoBackup(data_dir.join(BACKUPS)))?;
    // The user agreed to what they were shown, not to going back further or dropping more.
    if plan.offer != *offered {
        return Err(StoreError::RecoveryChanged);
    }
    let (files, kept) = match &plan.restore {
        Some((at, backup, files)) => (files.clone(), Some(replace(data_dir, *at, backup, files, now)?)),
        None => (Vec::new(), None),
    };
    // A crash before this leaves the restored copy with its unreadable blocks; the next writer
    // meets them, and the user is offered the repair of that copy.
    if !plan.repairs.is_empty() || !plan.drops.is_empty() {
        if !plan.repairs.is_empty() {
            remove_index(data_dir)?;
        }
        repair::repair(&data_dir.join(ARCHIVE), &plan.repairs, &plan.drops)?;
    }
    Ok(Recovered { files, kept, repaired: plan.repairs.len(), dropped: plan.drops.len() })
}

fn plan(data_dir: &Path, reported: &Path) -> Result<Option<Plan>> {
    let backups = usable_backups(data_dir)?;
    let mut replaced = Vec::new();
    for (file, db) in AUTHORITATIVE {
        if damaged(&data_dir.join(file), db)? {
            replaced.push(file);
        }
    }
    let live_blocks = if replaced.contains(&ARCHIVE) {
        Vec::new()
    } else {
        repair::unreadable_blocks(&data_dir.join(ARCHIVE))?
    };
    // The reported database goes back to the backup even when SQLite's checks pass, unless it is
    // the archive and unreadable blocks explain the damage: those are repaired in place.
    if let Some((file, _)) =
        AUTHORITATIVE.iter().find(|(file, _)| reported.file_name().is_some_and(|name| name == *file))
        && !replaced.contains(file)
        && !(*file == ARCHIVE && !live_blocks.is_empty())
    {
        replaced.push(file);
    }
    // The archive whose blocks are repaired: the live one, or the backup's copy that replaces it.
    let mut repaired = data_dir.join(ARCHIVE);
    let (restore, blocks) = if replaced.is_empty() {
        (None, live_blocks)
    } else {
        let Some((at, backup)) = backups.first() else { return Ok(None) };
        let blocks = if replaced.contains(&ARCHIVE) {
            repaired = backup.join(ARCHIVE);
            repair::unreadable_blocks(&repaired)?
        } else {
            live_blocks
        };
        (Some((*at, backup.clone(), replaced)), blocks)
    };
    let copies = Copies::open(&repaired, backups.iter().map(|(_, backup)| backup.join(ARCHIVE)))?;
    let (mut repairs, mut lost) = (Vec::new(), Vec::new());
    for block in blocks {
        match copies.find(&block)? {
            Some(from) => repairs.push((block, from)),
            None => lost.push(block),
        }
    }
    // Blocks come ordered by file, so one entry per file is left.
    lost.dedup_by_key(|block| block.key.file_id);
    let dropped = lost.iter().map(|block| dropped_file(data_dir, block)).collect();
    Ok(Some(Plan {
        offer: Recovery { restore: restore.as_ref().map(|(at, ..)| *at), dropped },
        restore,
        repairs,
        drops: lost.iter().map(|block| block.key.file_id).collect(),
    }))
}

/// Names the conversation of a file to be dropped from what the index holds; a missing or damaged
/// index names only the file.
fn dropped_file(data_dir: &Path, block: &Unreadable) -> DroppedFile {
    let conversation = Connection::open_with_flags(data_dir.join(INDEX), OpenFlags::SQLITE_OPEN_READ_ONLY)
        .and_then(|conn| {
            conn.query_row(
                "SELECT p.session_id, s.first_prompt FROM file_progress p
                 LEFT JOIN session s ON s.agent = ?2 AND s.session_id = p.session_id WHERE p.file_id = ?1",
                rusqlite::params![block.key.file_id, block.agent],
                |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, Option<String>>(1)?)),
            )
            .optional()
        })
        .ok()
        .flatten();
    let (session_id, first_prompt) = conversation.unwrap_or_default();
    DroppedFile { agent: block.agent.clone(), path: block.path.clone(), session_id, first_prompt }
}

/// Complete backups whose databases pass a check and are not newer than this program's schema,
/// newest first.
fn usable_backups(data_dir: &Path) -> Result<Vec<(Millis, PathBuf)>> {
    let root = data_dir.join(BACKUPS);
    let mut found = complete(&root)?;
    found.sort_unstable_by(|a, b| b.cmp(a));
    Ok(found
        .into_iter()
        .map(|at| (at, root.join(at.to_string())))
        .filter(|(_, backup)| {
            AUTHORITATIVE.iter().all(|(file, db)| recovery::inspect(&backup.join(file), *db, true).is_ok())
        })
        .collect())
}

/// Missing, or physically unreadable. A healthy file written by a newer Catch is not damaged.
fn damaged(path: &Path, db: schema::Db) -> Result<bool> {
    if !path.try_exists()? {
        return Ok(true);
    }
    match recovery::inspect(path, db, true) {
        Ok(()) => Ok(false),
        Err(error) if recovery::corruption(&error) => Ok(true),
        Err(error) => Err(error),
    }
}

/// Replaces `files` with their copies in `backup`, written at `at`, and removes the index, in steps
/// a crash at any point can repeat. Returns where the replaced files were moved.
fn replace(
    data_dir: &Path,
    at: Millis,
    backup: &Path,
    files: &[&'static str],
    now: Millis,
) -> Result<PathBuf> {
    // Until a damaged file moves, an interrupted restore has changed nothing but these copies.
    for file in files {
        let staged = data_dir.join(format!("{file}.{STAGED}"));
        remove_if_present(&staged)?;
        fs::copy(backup.join(file), &staged)?;
        // Windows flushes only a handle opened for writing.
        OpenOptions::new().write(true).open(&staged)?.sync_all()?;
    }
    let kept = data_dir.join(DAMAGED).join(now.to_string());
    fs::create_dir_all(&kept)?;
    set_aside_newer_backups(data_dir, at, &kept)?;
    // The index describes the damaged files. It goes before them, so it never meets the restored
    // archive; a missing index is rebuilt in full.
    remove_index(data_dir)?;
    for file in files {
        // The database first, then its logs: a log left beside the restored copy would be
        // replayed into it, and a database left without its log could pass a later check.
        for suffix in std::iter::once("").chain(COMPANIONS) {
            let name = format!("{file}{suffix}");
            move_if_present(&data_dir.join(&name), &kept.join(&name))?;
        }
        fs::rename(data_dir.join(format!("{file}.{STAGED}")), data_dir.join(file))?;
    }
    sync_dir(data_dir)?;
    Ok(kept)
}

/// Removed before restoring bodies: even a crash must not leave an index that skips redaction.
fn remove_index(data_dir: &Path) -> Result<()> {
    for suffix in std::iter::once("").chain(COMPANIONS) {
        remove_if_present(&data_dir.join(format!("{INDEX}{suffix}")))?;
    }
    sync_dir(data_dir)?;
    Ok(())
}

/// Moves the backups newer than `at` into `kept`. Each failed its check, or the recovery would go
/// back to it, and each belongs to the history the recovery abandons: the archive that follows
/// gives new files ids again from the older copy, so a block they hold could later match another
/// file. They are kept beside the damaged files, not deleted.
fn set_aside_newer_backups(data_dir: &Path, at: Millis, kept: &Path) -> Result<()> {
    let root = data_dir.join(BACKUPS);
    let newer: Vec<Millis> = complete(&root)?.into_iter().filter(|&backup| backup > at).collect();
    if newer.is_empty() {
        return Ok(());
    }
    let aside = kept.join(BACKUPS);
    fs::create_dir_all(&aside)?;
    for backup in newer {
        fs::rename(root.join(backup.to_string()), aside.join(backup.to_string()))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
