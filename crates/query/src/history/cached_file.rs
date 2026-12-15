//! Keep only the last record provisional: its next neighbor can arrive in a later append.
use catch_source::{JsonlIdentity, JsonlSnapshot};

use super::{
    FILE_BUDGET,
    entries::Entries,
    lines::{Line, Lines},
    projection::Projection,
    source::ReadError,
};

#[derive(Clone, Copy)]
struct Anchor {
    offset: u64,
    sequence: u64,
}

impl From<&Line> for Anchor {
    fn from(line: &Line) -> Self {
        Self { offset: line.offset.expect("original record offset"), sequence: line.sequence }
    }
}

pub(super) struct CachedFile {
    pub identity: JsonlIdentity,
    settled: Entries,
    tail: Entries,
    previous: Option<Anchor>,
    last: Option<Anchor>,
}

impl CachedFile {
    pub fn entries(&self) -> Entries {
        let mut entries = self.settled.clone();
        entries.extend(self.tail.clone());
        entries
    }

    pub fn bytes(&self) -> usize {
        self.settled.retained_bytes() + self.tail.retained_bytes() + std::mem::size_of::<Self>()
    }

    pub fn read(
        projection: &Projection<'_>,
        mut source: JsonlSnapshot,
        cached: Option<&Self>,
    ) -> Result<Self, ReadError> {
        let old = match cached {
            Some(old) if source.extends(&old.identity)? => Some(old),
            _ => None,
        };
        let identity = source.identity.clone();
        let start = old.and_then(|old| old.previous.or(old.last));
        let mut lines = Lines::at(
            source.into_reader(start.map_or(0, |a| a.offset))?,
            start.map_or(0, |a| a.offset),
            start.map_or(0, |a| a.sequence),
        );
        let mut previous = if old.is_some_and(|old| old.previous.is_some()) { lines.next()? } else { None };
        let mut current = lines.next()?;
        if old.is_none() {
            projection.check_header(current.as_ref()).map_err(ReadError::Archive)?;
        }
        let mut result = Self {
            identity,
            settled: old.map_or_else(Entries::default, |old| old.settled.clone()),
            tail: Entries::default(),
            previous: None,
            last: None,
        };
        while let Some(line) = current {
            let next = lines.next()?;
            let destination = if next.is_some() { &mut result.settled } else { &mut result.tail };
            projection.append(destination, previous.as_ref(), &line, next.as_ref());
            if result.settled.bytes > FILE_BUDGET {
                return Err(ReadError::Limit);
            }
            result.previous = previous.as_ref().map(Anchor::from);
            result.last = Some(Anchor::from(&line));
            previous = Some(line);
            current = next;
        }
        Ok(result)
    }
}
