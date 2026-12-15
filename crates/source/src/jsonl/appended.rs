//! The complete lines appended to a JSONL since a cursor, read one at a time, so that reading holds
//! the longest line rather than the file, decoded or not.

use std::collections::VecDeque;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};

use catch_domain::{Cursor, Fingerprint};
use xxhash_rust::xxh3::xxh3_64;

use super::FileVersion;

/// How many bytes at the start of the file and before the read offset the fingerprint covers.
const FINGERPRINT_SPAN: usize = 4096;

/// Large enough that a file is read in few system calls; a line longer than this still comes whole.
const READ_BUFFER: usize = 64 * 1024;

pub(super) struct AppendedLines {
    reader: BufReader<Box<dyn Read>>,
    seen: Seen,
    line: Vec<u8>,
    rewritten: bool,
    version: FileVersion,
}

impl AppendedLines {
    /// Starts after `cursor` when the file still begins with what it describes, otherwise at the
    /// start of the file, which is then rewritten. A compressed file is decoded as it is read, both
    /// to check the cursor and to read past it.
    pub(super) fn open(file: File, version: FileVersion, cursor: Option<&Cursor>) -> io::Result<Self> {
        let (reader, seen, rewritten) = match cursor {
            None => (from_start(file, version.compressed)?, Seen::default(), false),
            Some(cursor) if version.compressed => decoded_after(file, cursor)?,
            Some(cursor) => plain_after(file, version.size, cursor)?,
        };
        Ok(Self {
            reader: BufReader::with_capacity(READ_BUFFER, reader),
            seen,
            line: Vec::new(),
            rewritten,
            version,
        })
    }

    /// The file no longer continues what the cursor described, so the lines start at its beginning.
    pub(super) fn rewritten(&self) -> bool {
        self.rewritten
    }

    /// The next complete line that is not blank, without its line ending. A trailing line without a
    /// newline ends the read, since the agent may still be writing it.
    pub(super) fn next_line(&mut self) -> io::Result<Option<&[u8]>> {
        loop {
            self.line.clear();
            self.reader.read_until(b'\n', &mut self.line)?;
            if self.line.last() != Some(&b'\n') {
                return Ok(None);
            }
            self.seen.push(&self.line);
            let line = &self.line[..self.line.len() - 1];
            let end = line.strip_suffix(b"\r").unwrap_or(line).len();
            if !self.line[..end].iter().all(u8::is_ascii_whitespace) {
                return Ok(Some(&self.line[..end]));
            }
        }
    }

    /// Where the next read continues: after the last complete line returned or skipped.
    pub(super) fn cursor(&self) -> Cursor {
        Cursor {
            offset: self.seen.offset,
            fingerprint: self.seen.fingerprint(),
            size: self.version.size,
            modified: self.version.modified,
            compressed: self.version.compressed,
        }
    }
}

type Start = (Box<dyn Read>, Seen, bool);

fn from_start(file: File, compressed: bool) -> io::Result<Box<dyn Read>> {
    Ok(if compressed { Box::new(zstd::stream::read::Decoder::new(file)?) } else { Box::new(file) })
}

fn plain_after(mut file: File, size: u64, cursor: &Cursor) -> io::Result<Start> {
    if size >= cursor.offset {
        let seen = Seen::read(&mut file, cursor.offset)?;
        if seen.fingerprint() == cursor.fingerprint {
            file.seek(SeekFrom::Start(cursor.offset))?;
            return Ok((Box::new(file), seen, false));
        }
    }
    file.seek(SeekFrom::Start(0))?;
    Ok((Box::new(file), Seen::default(), true))
}

/// Decodes up to the cursor, remembering only the bytes its fingerprint covers, and continues with
/// the same decoder when they match.
fn decoded_after(mut file: File, cursor: &Cursor) -> io::Result<Start> {
    let mut decoder = zstd::stream::read::Decoder::new(file.try_clone()?)?;
    let mut seen = Seen::default();
    let mut chunk = vec![0; READ_BUFFER];
    while seen.offset < cursor.offset {
        let want = usize::try_from(cursor.offset - seen.offset).unwrap_or(usize::MAX).min(chunk.len());
        let read = match decoder.read(&mut chunk[..want]) {
            Ok(0) => break,
            Ok(read) => read,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        };
        seen.push(&chunk[..read]);
    }
    if seen.offset == cursor.offset && seen.fingerprint() == cursor.fingerprint {
        return Ok((Box::new(decoder), seen, false));
    }
    drop(decoder);
    file.seek(SeekFrom::Start(0))?;
    Ok((from_start(file, true)?, Seen::default(), true))
}

/// The bytes before a read position that its fingerprint covers: the first and the last
/// [`FINGERPRINT_SPAN`] bytes, which overlap in a short file.
#[derive(Default)]
pub(super) struct Seen {
    offset: u64,
    head: Vec<u8>,
    tail: VecDeque<u8>,
}

impl Seen {
    /// Reads them at `offset` of a file that can seek; a file shorter than `offset` yields fewer
    /// bytes, whose fingerprint then matches no cursor at `offset`.
    pub(super) fn read(file: &mut (impl Read + Seek), offset: u64) -> io::Result<Self> {
        let span = offset.min(FINGERPRINT_SPAN as u64);
        Ok(Self {
            offset,
            head: read_range(file, 0, span)?,
            tail: read_range(file, offset - span, span)?.into(),
        })
    }

    fn push(&mut self, bytes: &[u8]) {
        self.offset += bytes.len() as u64;
        let room = FINGERPRINT_SPAN - self.head.len();
        self.head.extend_from_slice(&bytes[..room.min(bytes.len())]);
        let kept = &bytes[bytes.len().saturating_sub(FINGERPRINT_SPAN)..];
        let excess = (self.tail.len() + kept.len()).saturating_sub(FINGERPRINT_SPAN);
        self.tail.drain(..excess);
        self.tail.extend(kept);
    }

    pub(super) fn fingerprint(&self) -> Fingerprint {
        let (first, second) = self.tail.as_slices();
        let tail = [first, second].concat();
        Fingerprint {
            head_len: u32::try_from(self.head.len()).unwrap_or(u32::MAX),
            head: xxh3_64(&self.head),
            tail_len: u32::try_from(tail.len()).unwrap_or(u32::MAX),
            tail: xxh3_64(&tail),
        }
    }
}

fn read_range(file: &mut (impl Read + Seek), start: u64, len: u64) -> io::Result<Vec<u8>> {
    file.seek(SeekFrom::Start(start))?;
    let mut buf = Vec::new();
    file.take(len).read_to_end(&mut buf)?;
    Ok(buf)
}
