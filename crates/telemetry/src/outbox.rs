//! Records waiting to be sent, one JSON line each, in a file per stream. One app runs per profile
//! (ADR-0002 §7) and its threads share this behind a mutex, so files need no lock of their own.

use std::fs::{self, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::{Common, Kind};

/// Together the two files hold at most 5 MiB.
const FILE_BYTES: u64 = 5 * 1_048_576 / 2;
/// A record older than this is dropped unsent.
pub(crate) const KEEP_SECONDS: i64 = 7 * 86_400;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Record {
    pub(crate) uuid: String,
    /// Unix seconds: whole seconds keep the two streams from matching record by record.
    pub(crate) at: i64,
    pub(crate) event: String,
    pub(crate) properties: Map<String, Value>,
    pub(crate) common: Common,
}

impl Record {
    pub(crate) fn new(event: &str, properties: Map<String, Value>, common: &Common, at: i64) -> Self {
        Self {
            uuid: uuid::Uuid::new_v4().to_string(),
            at,
            event: event.to_owned(),
            properties,
            common: common.clone(),
        }
    }
}

pub(crate) struct Outbox {
    dir: PathBuf,
}

impl Outbox {
    pub(crate) fn new(dir: &Path) -> Self {
        Self { dir: dir.to_owned() }
    }

    fn path(&self, kind: Kind) -> PathBuf {
        self.dir.join(format!("{}.jsonl", kind.name()))
    }

    pub(crate) fn append(&mut self, kind: Kind, record: &Record) -> std::io::Result<()> {
        fs::create_dir_all(&self.dir)?;
        let mut line = serde_json::to_string(record).map_err(std::io::Error::other)?;
        line.push('\n');
        let path = self.path(kind);
        let len = fs::metadata(&path).map_or(0, |meta| meta.len());
        if len.saturating_add(line.len() as u64) > FILE_BYTES {
            // Keep the newest half so a long offline spell does not end in a rewrite per event.
            let mut kept = self.read(kind, record.at);
            let mut bytes = 0;
            let start = kept
                .iter()
                .rposition(|kept| {
                    bytes += serde_json::to_string(kept).map_or(0, |text| text.len() + 1) as u64;
                    bytes > FILE_BYTES / 2
                })
                .map_or(0, |at| at + 1);
            kept.drain(..start);
            self.rewrite(kind, &kept)?;
        }
        let mut file = OpenOptions::new().create(true).read(true).append(true).open(path)?;
        // A write cut short by a crash leaves a line without its end; this record must not join it.
        if ends_unterminated(&mut file)? {
            line.insert(0, '\n');
        }
        file.write_all(line.as_bytes())
    }

    /// The records still worth sending at `now`, oldest first. Unreadable lines are skipped: a
    /// torn write after a crash must not stop the rest from going out.
    pub(crate) fn read(&self, kind: Kind, now: i64) -> Vec<Record> {
        let Ok(text) = fs::read_to_string(self.path(kind)) else { return Vec::new() };
        text.lines()
            .filter_map(|line| serde_json::from_str::<Record>(line).ok())
            .filter(|record| now.saturating_sub(record.at) <= KEEP_SECONDS)
            .collect()
    }

    /// Drops the given records once PostHog has them or refused them for good.
    pub(crate) fn remove(&mut self, kind: Kind, uuids: &[String], now: i64) -> std::io::Result<()> {
        let kept: Vec<_> =
            self.read(kind, now).into_iter().filter(|record| !uuids.contains(&record.uuid)).collect();
        self.rewrite(kind, &kept)
    }

    /// Deletes every unsent record of a stream the user turned off.
    pub(crate) fn clear(&mut self, kind: Kind) -> std::io::Result<()> {
        let path = self.path(kind);
        let remove = |file: &Path| match fs::remove_file(file) {
            Err(err) if err.kind() != std::io::ErrorKind::NotFound => Err(err),
            _ => Ok(()),
        };
        // Try both files even when one is inaccessible.
        remove(&path).and(remove(&path.with_extension("jsonl.partial")))
    }

    fn rewrite(&self, kind: Kind, records: &[Record]) -> std::io::Result<()> {
        let mut text = String::new();
        for record in records {
            text.push_str(&serde_json::to_string(record).map_err(std::io::Error::other)?);
            text.push('\n');
        }
        let path = self.path(kind);
        let partial = path.with_extension("jsonl.partial");
        fs::write(&partial, text)?;
        fs::rename(partial, path)
    }
}

fn ends_unterminated(file: &mut fs::File) -> std::io::Result<bool> {
    if file.metadata()?.len() == 0 {
        return Ok(false);
    }
    file.seek(SeekFrom::End(-1))?;
    let mut last = [0u8];
    file.read_exact(&mut last)?;
    Ok(last[0] != b'\n')
}

#[test]
fn withdrawal_removes_the_queue_even_if_the_staging_file_cannot_be_removed() {
    let dir = tempfile::tempdir().unwrap();
    let mut queue = Outbox::new(dir.path());
    let path = queue.path(Kind::Error);
    fs::write(&path, "pending").unwrap();
    fs::create_dir(path.with_extension("jsonl.partial")).unwrap();
    assert!(queue.clear(Kind::Error).is_err());
    assert!(!path.exists());
}

#[test]
fn withdrawal_removes_staged_records_even_if_the_main_queue_cannot_be_removed() {
    let dir = tempfile::tempdir().unwrap();
    let mut queue = Outbox::new(dir.path());
    let path = queue.path(Kind::Error);
    let partial = path.with_extension("jsonl.partial");
    fs::create_dir(path).unwrap();
    fs::write(&partial, "staged").unwrap();
    assert!(queue.clear(Kind::Error).is_err());
    assert!(!partial.exists());
}
