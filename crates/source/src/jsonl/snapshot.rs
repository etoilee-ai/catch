//! A raw-file identity and a bounded decoded stream from the same open descriptor.
use std::fs::File;
use std::io::{self, Read};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use catch_domain::Cursor;

use super::{fingerprint, is_compressed, reader_at};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct JsonlIdentity {
    pub cursor: Cursor,
    modified: Option<SystemTime>,
}

pub struct JsonlSnapshot {
    file: File,
    pub identity: JsonlIdentity,
}

impl JsonlSnapshot {
    pub fn open(path: &Path) -> io::Result<Self> {
        crate::assert_test_source_path(path);
        let mut file = File::open(path)?;
        let meta = file.metadata()?;
        let size = meta.len();
        let modified = meta.modified().ok();
        let cursor = Cursor {
            offset: size,
            size,
            modified: modified
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |t| i64::try_from(t.as_millis()).unwrap_or(i64::MAX)),
            compressed: is_compressed(path),
            fingerprint: fingerprint(&mut file, size)?,
        };
        Ok(Self { file, identity: JsonlIdentity { cursor, modified } })
    }

    pub fn extends(&mut self, previous: &JsonlIdentity) -> io::Result<bool> {
        let old = &previous.cursor;
        Ok(!old.compressed
            && !self.identity.cursor.compressed
            && self.identity.cursor.size > old.size
            && fingerprint(&mut self.file, old.offset)? == old.fingerprint)
    }

    pub fn into_reader(self, offset: u64) -> io::Result<Box<dyn Read>> {
        reader_at(self.file, self.identity.cursor.compressed, offset, Some(self.identity.cursor.size))
    }
}
