//! Records read from a source file, taken one at a time so that a large file is never held whole.

use std::io;

use catch_domain::Cursor;

/// The records appended to a source file since a cursor, as the archive keeps them, in file order.
pub trait RecordStream {
    /// The file no longer continues what the cursor described: the records are its whole content
    /// and replace the archived version. Known before the first record.
    fn rewritten(&self) -> bool;

    fn next_record(&mut self) -> io::Result<Option<String>>;

    /// Where the next read continues, after the records taken so far.
    fn cursor(&self) -> Cursor;
}

/// Records collected from a [`RecordStream`], for readers and tests that need them all at once.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReadBatch {
    /// Records as the archive keeps them: one JSON value per record, in file order.
    pub records: Vec<String>,
    pub cursor: Cursor,
    /// The file no longer continues what the cursor described; `records` is its whole content and
    /// replaces the archived version.
    pub rewritten: bool,
}

impl ReadBatch {
    /// Takes every record of `stream`.
    pub fn collect(stream: &mut dyn RecordStream) -> io::Result<Self> {
        let mut records = Vec::new();
        while let Some(record) = stream.next_record()? {
            records.push(record);
        }
        Ok(Self { records, cursor: stream.cursor(), rewritten: stream.rewritten() })
    }

    /// Gives the records back one at a time, with the cursor after all of them.
    pub fn into_stream(self) -> Box<dyn RecordStream> {
        Box::new(BatchStream {
            records: self.records.into_iter(),
            cursor: self.cursor,
            rewritten: self.rewritten,
        })
    }
}

struct BatchStream {
    records: std::vec::IntoIter<String>,
    cursor: Cursor,
    rewritten: bool,
}

impl RecordStream for BatchStream {
    fn rewritten(&self) -> bool {
        self.rewritten
    }

    fn next_record(&mut self) -> io::Result<Option<String>> {
        Ok(self.records.next())
    }

    fn cursor(&self) -> Cursor {
        self.cursor
    }
}
