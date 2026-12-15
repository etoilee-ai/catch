//! Writes one session file, plain or zstd-compressed as Codex can store rollouts, and counts what
//! the corpus manifest reports about it.

use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use serde_json::Value;

enum Sink {
    Plain(BufWriter<File>),
    Zstd(zstd::stream::write::Encoder<'static, BufWriter<File>>),
}

pub struct Jsonl {
    path: PathBuf,
    sink: Sink,
    /// Decoded bytes written so far.
    pub bytes: u64,
    pub longest_line: u64,
}

/// What one finished file adds to the manifest.
pub struct Written {
    pub decoded: u64,
    pub on_disk: u64,
    pub longest_line: u64,
}

impl Jsonl {
    pub fn create(path: &Path, compressed: bool) -> Result<Self, String> {
        let dir = path.parent().ok_or("a session file needs a directory")?;
        std::fs::create_dir_all(dir).map_err(|err| format!("{}: {err}", dir.display()))?;
        let file = File::create(path).map_err(|err| format!("{}: {err}", path.display()))?;
        let file = BufWriter::with_capacity(1 << 20, file);
        let sink = if compressed {
            Sink::Zstd(zstd::stream::write::Encoder::new(file, 3).map_err(|err| err.to_string())?)
        } else {
            Sink::Plain(file)
        };
        Ok(Self { path: path.to_owned(), sink, bytes: 0, longest_line: 0 })
    }

    pub fn write(&mut self, record: &Value) -> Result<(), String> {
        let mut line = serde_json::to_vec(record).map_err(|err| err.to_string())?;
        line.push(b'\n');
        let written = match &mut self.sink {
            Sink::Plain(out) => out.write_all(&line),
            Sink::Zstd(out) => out.write_all(&line),
        };
        written.map_err(|err| format!("{}: {err}", self.path.display()))?;
        self.bytes += line.len() as u64;
        self.longest_line = self.longest_line.max(line.len() as u64);
        Ok(())
    }

    /// Flushes the file and dates it at its last record, so a sync reads files in the order the
    /// conversations happened (newest first, ADR-0005 §1) whatever order they were generated in.
    pub fn finish(self, modified_ms: u64) -> Result<Written, String> {
        let error = |err: std::io::Error| format!("{}: {err}", self.path.display());
        let out = match self.sink {
            Sink::Plain(out) => out,
            Sink::Zstd(out) => out.finish().map_err(error)?,
        };
        let file = out.into_inner().map_err(|err| error(err.into_error()))?;
        file.set_modified(UNIX_EPOCH + Duration::from_millis(modified_ms)).map_err(error)?;
        let on_disk = file.metadata().map_err(error)?.len();
        Ok(Written { decoded: self.bytes, on_disk, longest_line: self.longest_line })
    }
}
