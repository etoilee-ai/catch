//! Daily backups of the authoritative databases (ADR-0008), written by the engine that holds the
//! writer, after a sync and never as part of one: a sync's result does not depend on a backup.

use std::fmt::Write as _;
use std::path::Path;

use catch_domain::Millis;
use catch_store::{BackupRun, Recovered, Recovery, StoreError};

use crate::Engine;
use crate::health::{SyncRuns, utc};
use crate::runtime_log::{Details, Event, LOW_DISK_SPACE, record, record_with};

/// After a backup that failed, such as on a full disk, or that waited for room, the next try waits
/// this long rather than come after every sync, which can copy the whole archive each time.
const RETRY_AFTER: Millis = 60 * 60 * 1000;

/// A backup that was due and was not written: when, and why.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum BackupMiss {
    /// Writing it failed, with the store error of this label.
    Failed { at: Millis, cause: String },
    /// The data's volume had `available` bytes left, fewer than the `needed` it takes.
    LowSpace { at: Millis, available: u64, needed: u64 },
}

impl BackupMiss {
    fn at(&self) -> Millis {
        match self {
            Self::Failed { at, .. } | Self::LowSpace { at, .. } => *at,
        }
    }
}

impl Engine {
    /// Writes a backup when one is due and the data's volume has room for it, after a sync that
    /// succeeded. A backup that failed, that waited for room or that copied an archive block Catch
    /// cannot read is recorded in the runtime log, and the first two in the diagnostics too; none
    /// fails the sync.
    pub fn back_up_if_due(&mut self) -> Result<BackupRun, StoreError> {
        self.steps.begin(catch_domain::SyncStage::Backup, None);
        let result = self.back_up_at(crate::now(), catch_store::available_space);
        match &result {
            Err(error) => record_with(Event::BackupFailed, &Details::store_cause(error)),
            Ok(BackupRun::LowSpace { .. }) => record_with(Event::BackupSkipped, &Details::low_disk_space()),
            Ok(BackupRun::Written(backup)) if !backup.blocks_readable => record(Event::BackupUnreadableBlock),
            Ok(_) => {}
        }
        result
    }

    fn back_up_at(
        &mut self,
        now: Millis,
        available: impl FnOnce(&Path) -> std::io::Result<u64>,
    ) -> Result<BackupRun, StoreError> {
        let missed = self.runs.backup_miss.as_ref().map(BackupMiss::at);
        // A fenced store holds damage a backup must not copy over the good ones.
        if self.fence().is_err() || missed.is_some_and(|at| (at..at + RETRY_AFTER).contains(&now)) {
            return Ok(BackupRun::NotDue);
        }
        let result = self.store.back_up_if_due(now, available);
        self.runs.backup_miss = match &result {
            Ok(BackupRun::LowSpace { available, needed }) => {
                Some(BackupMiss::LowSpace { at: now, available: *available, needed: *needed })
            }
            Ok(_) => None,
            Err(error) => Some(BackupMiss::Failed { at: now, cause: error.label() }),
        };
        result
    }

    /// The authoritative database this engine stopped writing because it is damaged.
    pub fn damaged_store(&self) -> Option<&Path> {
        self.damaged_archive.as_deref()
    }
}

/// The backups part of the diagnostics text: when the newest backup was written and, when the last
/// one due was not, when and why, as a label rather than the error's words.
pub(crate) fn append_diagnostics(out: &mut String, data_dir: &Path, runs: &SyncRuns) {
    let newest = match catch_store::newest_backup(data_dir) {
        Ok(Some(at)) => utc(at),
        Ok(None) => "none yet".to_owned(),
        Err(error) => format!("unavailable ({})", error.label()),
    };
    let _ = writeln!(out, "\nBackups\n  newest: {newest}");
    match &runs.backup_miss {
        Some(BackupMiss::Failed { at, cause }) => {
            let _ = writeln!(out, "  last due backup failed at {}: {cause}", utc(*at));
        }
        Some(BackupMiss::LowSpace { at, available, needed }) => {
            let (free, needed) = (available >> 20, needed >> 20);
            let at = utc(*at);
            let _ = writeln!(
                out,
                "  last due backup skipped at {at}: {LOW_DISK_SPACE} ({free} MiB free, {needed} MiB needed)"
            );
        }
        None => {}
    }
}

/// Recovers `reported`, the damaged archive or settings in `data_dir`, as `offered`, which the user
/// agreed to: from a backup and by repairing the archive's unreadable blocks. No writer may be open.
pub fn recover(data_dir: &Path, reported: &Path, offered: &Recovery) -> Result<Recovered, StoreError> {
    catch_store::recover(data_dir, reported, offered, crate::now())
}

#[cfg(test)]
mod tests {
    use catch_domain::HostEnv;
    use catch_store::{BACKUP_INTERVAL, Writer};

    use super::*;

    fn room(_: &Path) -> std::io::Result<u64> {
        Ok(u64::MAX)
    }

    fn diagnostics(engine: &Engine, host: &HostEnv) -> String {
        crate::health::diagnostics(Ok(&[]), &[], engine.runs(), "0.1.0", &host.home, 0)
    }

    #[test]
    fn a_failed_backup_waits_an_hour_before_the_next_try() {
        let dir = tempfile::tempdir().unwrap();
        let host = HostEnv { home: dir.path().into(), vars: Default::default() };
        let mut engine = Engine::new(Writer::open(dir.path()).unwrap(), Vec::new(), host.clone());
        // A file where the backups directory belongs makes every backup fail.
        std::fs::write(dir.path().join("backups"), b"").unwrap();
        assert!(engine.back_up_at(RETRY_AFTER, room).is_err());
        let failed = format!("\n  last due backup failed at {}: io_", utc(RETRY_AFTER));
        assert!(diagnostics(&engine, &host).contains(&failed), "{}", diagnostics(&engine, &host));
        assert_eq!(engine.back_up_at(2 * RETRY_AFTER - 1, room).unwrap(), BackupRun::NotDue);
        std::fs::remove_file(dir.path().join("backups")).unwrap();
        let written = engine.back_up_at(2 * RETRY_AFTER, room).unwrap();
        assert!(matches!(written, BackupRun::Written(backup) if backup.at == 2 * RETRY_AFTER));
        drop(engine);
        assert_eq!(catch_store::restorable_backup(dir.path()).unwrap(), Some(2 * RETRY_AFTER));
    }

    #[test]
    fn diagnostics_show_the_newest_backup_and_a_due_one_that_waits_for_room() {
        let dir = tempfile::tempdir().unwrap();
        let host = HostEnv { home: dir.path().into(), vars: Default::default() };
        let mut engine = Engine::new(Writer::open(dir.path()).unwrap(), Vec::new(), host.clone());
        assert!(diagnostics(&engine, &host).contains("\nBackups\n  newest: none yet\n"));
        engine.back_up_at(BACKUP_INTERVAL, room).unwrap();
        let skipped_at = 2 * BACKUP_INTERVAL;
        let skipped = engine.back_up_at(skipped_at, |_| Ok(1 << 20)).unwrap();
        let BackupRun::LowSpace { needed, .. } = skipped else { panic!("{skipped:?}") };
        let text = diagnostics(&engine, &host);
        let shown = format!(
            "\nBackups\n  newest: {}\n  last due backup skipped at {}: low_disk_space (1 MiB free, {} MiB needed)\n",
            utc(BACKUP_INTERVAL),
            utc(skipped_at),
            needed >> 20
        );
        assert!(text.contains(&shown), "{text}");
        // The next try waits as after a failure, and a backup written then clears what was shown.
        assert_eq!(engine.back_up_at(skipped_at + RETRY_AFTER - 1, room).unwrap(), BackupRun::NotDue);
        engine.back_up_at(skipped_at + RETRY_AFTER, room).unwrap();
        let text = diagnostics(&engine, &host);
        assert!(
            text.contains(&format!("\nBackups\n  newest: {}\n\n", utc(skipped_at + RETRY_AFTER))),
            "{text}"
        );
        assert!(!text.contains("last due backup"), "{text}");
    }
}
