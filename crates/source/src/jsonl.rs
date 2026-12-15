//! Reading JSON Lines files and their compressed snapshots without locking or writing them.

mod appended;
mod snapshot;
pub use snapshot::{JsonlIdentity, JsonlSnapshot};

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;
use std::time::UNIX_EPOCH;

use catch_domain::{Cursor, Fingerprint};

use appended::{AppendedLines, Seen};

use crate::RecordStream;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JsonlBatch {
    /// Complete lines only, without their line ending; empty lines are skipped.
    pub lines: Vec<String>,
    pub cursor: Cursor,
    pub rewritten: bool,
}

/// Opens the original records at a byte offset in the decoded JSONL.
pub fn open_jsonl_at(path: &Path, offset: u64) -> io::Result<Box<dyn Read>> {
    open(path, offset, false)
}

/// Opens a snapshot of a plain JSONL; compressed snapshots are decoded without a size cap.
pub fn open_jsonl_snapshot(path: &Path) -> io::Result<Box<dyn Read>> {
    open(path, 0, true)
}

fn open(path: &Path, offset: u64, snapshot: bool) -> io::Result<Box<dyn Read>> {
    crate::assert_test_source_path(path);
    let file = File::open(path)?;
    let length = if snapshot { Some(file.metadata()?.len()) } else { None };
    reader_at(file, is_compressed(path), offset, length)
}

pub(crate) fn reader_at(
    mut file: File,
    compressed: bool,
    offset: u64,
    length: Option<u64>,
) -> io::Result<Box<dyn Read>> {
    if compressed {
        file.seek(SeekFrom::Start(0))?;
        let mut decoded = zstd::stream::read::Decoder::new(file)?;
        if io::copy(&mut decoded.by_ref().take(offset), &mut io::sink())? != offset {
            return Err(io::Error::from(io::ErrorKind::UnexpectedEof));
        }
        return Ok(Box::new(decoded));
    }
    file.seek(SeekFrom::Start(offset))?;
    match length {
        Some(length) => Ok(Box::new(file.take(length.saturating_sub(offset)))),
        None => Ok(Box::new(file)),
    }
}

/// Reads the complete lines appended since `cursor`, or the whole file when `cursor` is `None` or
/// no longer matches the file. A trailing line without a newline is left for the next read, since
/// the agent may still be writing it. Returns `None` when encoding, size and mtime are unchanged.
pub fn read_appended(path: &Path, cursor: Option<&Cursor>) -> io::Result<Option<JsonlBatch>> {
    crate::files::SourceFiles::default().read_appended(path, cursor)
}

/// The lines [`read_appended`] reads, one record at a time, each reduced by `archive` to what the
/// archive keeps of it.
pub fn open_appended(
    path: &Path,
    cursor: Option<&Cursor>,
    archive: fn(&str) -> String,
) -> io::Result<Option<Box<dyn RecordStream>>> {
    crate::files::SourceFiles::default().open_appended(path, cursor, archive)
}

fn open_lines_file(file: File, path: &Path, cursor: Option<&Cursor>) -> io::Result<Option<AppendedLines>> {
    let meta = file.metadata()?;
    let size = meta.len();
    let compressed = is_compressed(path);
    let modified = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |since| i64::try_from(since.as_millis()).unwrap_or(i64::MAX));
    if cursor.is_some_and(|c| c.size == size && c.modified == modified && c.compressed == compressed) {
        return Ok(None);
    }
    AppendedLines::open(file, FileVersion { size, modified, compressed }, cursor).map(Some)
}

struct ArchivedLines {
    lines: AppendedLines,
    archive: fn(&str) -> String,
}

impl RecordStream for ArchivedLines {
    fn rewritten(&self) -> bool {
        self.lines.rewritten()
    }

    fn next_record(&mut self) -> io::Result<Option<String>> {
        Ok(self.lines.next_line()?.map(|line| (self.archive)(&String::from_utf8_lossy(line))))
    }

    fn cursor(&self) -> Cursor {
        self.lines.cursor()
    }
}

/// The indexer and history details decode each record independently.
pub fn decode_jsonl_line(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

/// Reuses a valid UTF-8 record's byte allocation; malformed records use the indexer's decoder.
pub fn decode_jsonl_record(bytes: Vec<u8>) -> String {
    String::from_utf8(bytes).unwrap_or_else(|error| decode_jsonl_line(error.as_bytes()))
}

fn is_compressed(path: &Path) -> bool {
    path.extension().is_some_and(|ext| ext == "zst")
}

#[derive(Clone, Copy)]
struct FileVersion {
    size: u64,
    modified: i64,
    compressed: bool,
}

fn fingerprint(file: &mut (impl Read + Seek), offset: u64) -> io::Result<Fingerprint> {
    Ok(Seen::read(file, offset)?.fingerprint())
}

impl crate::files::SourceFiles {
    pub fn open_appended(
        &self,
        path: &Path,
        cursor: Option<&Cursor>,
        archive: fn(&str) -> String,
    ) -> io::Result<Option<Box<dyn RecordStream>>> {
        Ok(open_lines_file(self.open(path)?, path, cursor)?
            .map(|lines| Box::new(ArchivedLines { lines, archive }) as Box<dyn RecordStream>))
    }
    pub fn read_appended(&self, path: &Path, cursor: Option<&Cursor>) -> io::Result<Option<JsonlBatch>> {
        let Some(mut appended) = open_lines_file(self.open(path)?, path, cursor)? else { return Ok(None) };
        let mut lines = Vec::new();
        while let Some(line) = appended.next_line()? {
            lines.push(decode_jsonl_line(line));
        }
        Ok(Some(JsonlBatch { lines, cursor: appended.cursor(), rewritten: appended.rewritten() }))
    }
    pub fn open_jsonl_at(&self, path: &Path, offset: u64) -> io::Result<Box<dyn Read>> {
        reader_at(self.open(path)?, is_compressed(path), offset, None)
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;

    fn append(path: &Path, text: &str) {
        let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap();
        file.write_all(text.as_bytes()).unwrap();
    }

    /// Forces the next read past the size/mtime shortcut, as a file system with coarse
    /// timestamps would leave it.
    fn stale(cursor: Cursor) -> Cursor {
        Cursor { size: u64::MAX, ..cursor }
    }

    #[test]
    fn reads_complete_lines_and_continues_after_them() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        append(&path, "{\"a\":1}\r\n\n{\"b\":2}\n{\"c\":");
        let first = read_appended(&path, None).unwrap().unwrap();
        assert_eq!(first.lines, ["{\"a\":1}", "{\"b\":2}"]);
        assert!(!first.rewritten);

        assert_eq!(read_appended(&path, Some(&first.cursor)).unwrap(), None);

        append(&path, "3}\n");
        let second = read_appended(&path, Some(&first.cursor)).unwrap().unwrap();
        assert_eq!(second.lines, ["{\"c\":3}"]);
        assert!(!second.rewritten);
    }

    #[test]
    fn a_rewritten_or_truncated_file_is_read_again_from_the_start() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        append(&path, "{\"a\":1}\n{\"b\":2}\n");
        let first = read_appended(&path, None).unwrap().unwrap();

        std::fs::write(&path, "{\"a\":1}\n{\"B\":2}\n{\"c\":3}\n").unwrap();
        let rewritten = read_appended(&path, Some(&stale(first.cursor))).unwrap().unwrap();
        assert!(rewritten.rewritten);
        assert_eq!(rewritten.lines.len(), 3);

        std::fs::write(&path, "{\"a\":1}\n").unwrap();
        let truncated = read_appended(&path, Some(&stale(rewritten.cursor))).unwrap().unwrap();
        assert!(truncated.rewritten);
        assert_eq!(truncated.lines, ["{\"a\":1}"]);
    }

    /// The archive resets a file it drops to the cursor of nothing read (ADR-0008), so the next
    /// sync takes the whole file again, compressed or not.
    #[test]
    fn a_cursor_of_nothing_read_reads_the_whole_file() {
        let dir = tempfile::tempdir().unwrap();
        let nothing = Cursor {
            offset: 0,
            fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
            size: 0,
            modified: 0,
            compressed: false,
        };
        let plain = dir.path().join("s.jsonl");
        append(&plain, "{\"a\":1}\n{\"b\":2}\n");
        let compressed = dir.path().join("s.jsonl.zst");
        std::fs::write(&compressed, zstd::encode_all(&b"{\"a\":1}\n{\"b\":2}\n"[..], 3).unwrap()).unwrap();
        for path in [plain, compressed] {
            let batch = read_appended(&path, Some(&nothing)).unwrap().unwrap();
            assert_eq!(batch.lines, ["{\"a\":1}", "{\"b\":2}"], "{}", path.display());
        }
    }

    /// Deterministic records of every shape the reader must keep apart: short and long lines on
    /// both sides of the fingerprint span, blank lines, CRLF endings, multi-byte and malformed
    /// UTF-8, and sometimes an unfinished last line.
    fn records(seed: u64) -> Vec<u8> {
        let mut state = seed;
        let mut next = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state
        };
        let mut out = Vec::new();
        for n in 0..next() % 40 {
            let repeat = usize::try_from(next() % 9000).unwrap();
            match next() % 6 {
                0 => out.extend_from_slice(format!("{{\"n\":{n}}}").as_bytes()),
                1 => out.extend_from_slice(format!("{{\"long\":\"{}\"}}", "x".repeat(repeat)).as_bytes()),
                2 => {}
                3 => out.extend_from_slice(b" \t "),
                4 => out.extend_from_slice(b"{\"bad\":\"\xff\xfe\"}"),
                _ => out.extend_from_slice(
                    format!("{{\"text\":\"{}\"}}", "\u{4e2d}".repeat(repeat / 4)).as_bytes(),
                ),
            }
            out.extend_from_slice(if next() % 3 == 0 { b"\r\n" } else { b"\n" });
        }
        if next() % 2 == 0 {
            out.extend_from_slice(b"{\"unfinished\":");
        }
        out
    }

    /// What reading `content` from `start` returns by definition: the complete non-blank lines,
    /// and a cursor after the last newline whose fingerprint hashes the first and the last 4096
    /// bytes before that offset.
    fn expected(content: &[u8], start: usize) -> (Vec<String>, Fingerprint, u64) {
        let end = start + content[start..].iter().rposition(|&b| b == b'\n').map_or(0, |i| i + 1);
        let lines = content[start..end]
            .split(|&b| b == b'\n')
            .map(|line| line.strip_suffix(b"\r").unwrap_or(line))
            .filter(|line| !line.iter().all(u8::is_ascii_whitespace))
            .map(decode_jsonl_line)
            .collect();
        let span = end.min(4096);
        let len = u32::try_from(span).unwrap();
        let fingerprint = Fingerprint {
            head_len: len,
            head: xxhash_rust::xxh3::xxh3_64(&content[..span]),
            tail_len: len,
            tail: xxhash_rust::xxh3::xxh3_64(&content[end - span..end]),
        };
        (lines, fingerprint, end as u64)
    }

    fn write(path: &Path, content: &[u8]) {
        let bytes =
            if is_compressed(path) { zstd::encode_all(content, 3).unwrap() } else { content.to_vec() };
        std::fs::write(path, bytes).unwrap();
    }

    fn assert_read(
        path: &Path,
        cursor: Option<&Cursor>,
        content: &[u8],
        start: u64,
        rewritten: bool,
    ) -> Cursor {
        let batch = read_appended(path, cursor.copied().map(stale).as_ref()).unwrap().unwrap();
        let (lines, fingerprint, offset) = expected(content, usize::try_from(start).unwrap());
        let context = format!("{} from {start}", path.display());
        assert_eq!(batch.lines, lines, "{context}");
        assert_eq!((batch.cursor.offset, batch.cursor.fingerprint), (offset, fingerprint), "{context}");
        assert_eq!(batch.cursor.compressed, is_compressed(path), "{context}");
        assert_eq!(batch.rewritten, rewritten, "{context}");
        batch.cursor
    }

    /// Cursors already stored must keep matching the files they describe, compressed or not, so
    /// a read never takes an unchanged file for a rewritten one, nor the reverse.
    #[test]
    fn reads_and_continues_as_the_cursor_defines() {
        let dir = tempfile::tempdir().unwrap();
        for seed in 1..=60_u64 {
            let content = records(seed);
            let cut = usize::try_from(seed * 7919).unwrap() % (content.len() + 1);
            for name in [format!("{seed}.jsonl"), format!("{seed}.jsonl.zst")] {
                let path = dir.path().join(name);
                write(&path, &content[..cut]);
                let first = assert_read(&path, None, &content[..cut], 0, false);

                write(&path, &content);
                let second = assert_read(&path, Some(&first), &content, first.offset, false);

                let truncated = &content[..cut / 2];
                write(&path, truncated);
                let shorter = (truncated.len() as u64) < second.offset;
                let start = if shorter { 0 } else { second.offset };
                assert_read(&path, Some(&second), truncated, start, shorter);

                if second.offset > 0 {
                    let mut changed = content.clone();
                    changed[0] ^= 0x20;
                    write(&path, &changed);
                    assert_read(&path, Some(&second), &changed, 0, true);
                }
            }
        }
        dir.close().unwrap();
    }
}
