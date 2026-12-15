use std::io::{self, BufRead, BufReader, Read};

use catch_source::history::MAX_RECORD_BYTES;

/// Large sessions are read front to back; the default 8 KiB buffer costs a read call per 8 KiB.
const READ_BUFFER: usize = 1024 * 1024;

pub(crate) struct Line {
    pub sequence: u64,
    pub text: Option<String>,
    pub offset: Option<u64>,
    pub length: u64,
}

pub(crate) struct Lines<R> {
    reader: Tracked<BufReader<R>>,
    offset: u64,
    sequence: u64,
}

impl<R: Read> Lines<R> {
    pub fn new(reader: R) -> Self {
        Self::at(reader, 0, 0)
    }

    pub fn at(reader: R, offset: u64, sequence: u64) -> Self {
        Self {
            reader: Tracked { inner: BufReader::with_capacity(READ_BUFFER, reader), last: None, blank: true },
            offset,
            sequence,
        }
    }

    pub fn next(&mut self) -> io::Result<Option<Line>> {
        loop {
            self.reader.last = None;
            self.reader.blank = true;
            let mut bytes = Vec::new();
            let mut length =
                self.reader.by_ref().take(MAX_RECORD_BYTES as u64 + 3).read_until(b'\n', &mut bytes)? as u64;
            if self.reader.last != Some(b'\n') && length > MAX_RECORD_BYTES as u64 {
                length += self.reader.skip_until(b'\n')? as u64;
            }
            if self.reader.last != Some(b'\n') {
                return Ok(None);
            }
            let offset = self.offset;
            self.offset += length;
            if self.reader.blank {
                continue;
            }
            let payload = bytes.strip_suffix(b"\n").unwrap_or(&bytes);
            let payload = payload.strip_suffix(b"\r").unwrap_or(payload);
            let payload_len = payload.len();
            let text =
                (length <= MAX_RECORD_BYTES as u64 + 2 && payload_len <= MAX_RECORD_BYTES).then(|| {
                    bytes.truncate(payload_len);
                    catch_source::decode_jsonl_record(bytes)
                });
            let length = if text.is_some() { payload_len as u64 } else { length };
            let sequence = self.sequence;
            self.sequence += 1;
            return Ok(Some(Line { sequence, text, offset: Some(offset), length }));
        }
    }
}

// Retain the delimiter and whitespace facts even when skip_until drains an oversized record.
struct Tracked<R> {
    inner: R,
    last: Option<u8>,
    blank: bool,
}

impl<R: BufRead> Read for Tracked<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let len = self.inner.read(buf)?;
        if len > 0 {
            self.last = Some(buf[len - 1]);
            self.blank &= buf[..len].iter().all(u8::is_ascii_whitespace);
        }
        Ok(len)
    }
}

impl<R: Read> BufRead for Tracked<BufReader<R>> {
    fn fill_buf(&mut self) -> io::Result<&[u8]> {
        self.inner.fill_buf()
    }

    fn consume(&mut self, amount: usize) {
        if amount > 0 {
            let buf = self.inner.buffer();
            self.last = Some(buf[amount - 1]);
            self.blank &= buf[..amount].iter().all(u8::is_ascii_whitespace);
        }
        self.inner.consume(amount);
    }
}
