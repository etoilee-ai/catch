//! The paths a file had before write tools moved it to where it is: what was written to it there
//! is its history too.

use std::collections::HashMap;
use std::ops::{Bound, RangeBounds};

use catch_domain::Millis;
use rusqlite::params;

use crate::paths::file_key;
use crate::{Reader, Result};

/// A move a write tool reported, with its paths keyed as the platform compares paths.
#[derive(Debug)]
pub(crate) struct Move {
    from: String,
    to: String,
    at: Millis,
}

/// The latest time before `?2` a write tool created a file at the path `?1` other than by moving
/// one there: what the path held before is another file.
pub(crate) const CREATED_SQL: &str = "SELECT max(w.at) FROM idx.file_write w
    WHERE w.path = ?1 AND w.action = 'created' AND w.at < ?2
      AND NOT EXISTS (SELECT 1 FROM idx.file_move m
                      WHERE m.file_id = w.file_id AND m.seq = w.seq AND m.to_path = w.path)";

/// A path the file had, keyed as the platform compares paths, and while it had it.
#[derive(Debug)]
pub(crate) struct EarlierPath {
    key: String,
    during: During,
}

type During = (Bound<Millis>, Bound<Millis>);

impl EarlierPath {
    /// Whether a write to `key` at `at` wrote the file while it had this path.
    pub(crate) fn holds(&self, key: &str, at: Option<Millis>) -> bool {
        self.key == key && at.is_some_and(|at| self.during.contains(&at))
    }

    pub(crate) fn key(&self) -> &str {
        &self.key
    }
}

impl Reader {
    /// Every move from one path to another. A move without a time cannot be placed among the
    /// writes, and one to another spelling of its path leaves the file where it was.
    pub(crate) fn moves(&self) -> Result<Vec<Move>> {
        let mut statement =
            self.conn.prepare("SELECT from_path, to_path, at FROM idx.file_move WHERE at IS NOT NULL")?;
        let rows = statement.query_map([], |row| {
            Ok(Move {
                from: file_key(&row.get::<_, String>(0)?),
                to: file_key(&row.get::<_, String>(1)?),
                at: row.get(2)?,
            })
        })?;
        let mut moves = Vec::new();
        for row in rows {
            let found = row?;
            if found.from != found.to {
                moves.push(found);
            }
        }
        Ok(moves)
    }

    /// The paths the file at each of `keys` had before moves brought it there. Creations are
    /// looked up only at the paths the moves lead back to, in the stored `spellings` of each.
    pub(crate) fn earlier_paths(
        &self,
        keys: &[String],
        moves: &[Move],
        spellings: &HashMap<String, Vec<String>>,
    ) -> Result<Vec<Vec<EarlierPath>>> {
        let mut statement = self.conn.prepare(CREATED_SQL)?;
        let mut created_before = |key: &str, before: Millis| -> Result<Option<Millis>> {
            let mut latest = None;
            for spelling in spellings.get(key).into_iter().flatten() {
                latest = latest.max(statement.query_row(params![spelling, before], |row| row.get(0))?);
            }
            Ok(latest)
        };
        keys.iter().map(|key| trace(key, moves, &mut created_before)).collect()
    }
}

impl Move {
    pub(crate) fn from(&self) -> &str {
        &self.from
    }
}

/// The paths the file at `key` had before each move brought it there, back through the moves that
/// brought it to those, each for the time it had it. `created_before` gives the latest time before
/// a time that a write tool created a file at a path other than by moving one there.
fn trace(
    key: &str,
    moves: &[Move],
    created_before: &mut impl FnMut(&str, Millis) -> Result<Option<Millis>>,
) -> Result<Vec<EarlierPath>> {
    let mut paths = Vec::new();
    let mut arrivals: Vec<&Move> = moves.iter().filter(|found| found.to == key).collect();
    // Each step goes back to an earlier move, so this ends even when a file returns to a path.
    while let Some(arrival) = arrivals.pop() {
        let there = &arrival.from;
        // While the file was at `key` its writes are listed as the path's own, and the moves that
        // brought it there are among the arrivals already.
        if there == key {
            continue;
        }
        // Before the move the file had been there since it was created there, or else since the
        // latest move there or away: what was there before a move away is another file, now
        // elsewhere, and what was there before a creation or a move there was replaced by it.
        let latest = moves
            .iter()
            .filter(|found| (found.from == *there || found.to == *there) && found.at < arrival.at)
            .max_by_key(|found| found.at);
        let created = created_before(there, arrival.at)?;
        let start = match (latest, created) {
            (_, Some(created)) if latest.is_none_or(|found| created >= found.at) => Bound::Included(created),
            (None, _) => Bound::Unbounded,
            // The move that brought it there is one of its writes there.
            (Some(found), _) if found.to == *there => {
                arrivals.push(found);
                Bound::Included(found.at)
            }
            (Some(found), _) => Bound::Excluded(found.at),
        };
        // The move away is listed where it arrived.
        paths.push(EarlierPath { key: there.clone(), during: (start, Bound::Excluded(arrival.at)) });
    }
    Ok(paths)
}

#[cfg(test)]
mod tests {
    use std::ops::Bound::{Excluded, Included, Unbounded};

    use super::*;

    fn moved(from: &str, to: &str, at: Millis) -> Move {
        Move { from: from.into(), to: to.into(), at }
    }

    fn during(paths: &[EarlierPath]) -> Vec<(&str, During)> {
        paths.iter().map(|path| (path.key(), path.during)).collect()
    }

    /// The paths the file at `key` had, when a file was created at /b at `created_at_b` only.
    fn traced(key: &str, moves: &[Move], created_at_b: Option<Millis>) -> Vec<EarlierPath> {
        let mut created_before = |there: &str, before| {
            assert_ne!(there, "/x", "only the paths the moves lead back to are looked up");
            Ok(created_at_b.filter(|at| there == "/b" && *at < before))
        };
        trace(key, moves, &mut created_before).unwrap()
    }

    #[test]
    fn a_file_had_each_path_from_the_move_there_until_the_move_away() {
        // Before /a moved to /b at 20, /b held another file, which left for /z at 10.
        let moves =
            [moved("/b", "/c", 40), moved("/a", "/b", 20), moved("/b", "/z", 10), moved("/x", "/y", 30)];
        let c = traced("/c", &moves, None);
        assert_eq!(during(&c), [("/b", (Included(20), Excluded(40))), ("/a", (Unbounded, Excluded(20)))]);
        // The move from /a is listed where it arrived, and a write without a time has no place.
        assert!(c[0].holds("/b", Some(20)) && !c[1].holds("/a", Some(20)) && !c[1].holds("/a", None));
        assert!(traced("/a", &moves, None).is_empty());

        // A file created at /b after the move from /a replaced that one; one created before it was
        // replaced by it.
        assert_eq!(during(&traced("/c", &moves, Some(30))), [("/b", (Included(30), Excluded(40)))]);
        assert_eq!(during(&traced("/c", &moves, Some(15))), during(&c));
    }

    #[test]
    fn a_file_that_returns_to_a_path_has_each_earlier_path_once() {
        let moves = [moved("/a", "/b", 10), moved("/b", "/a", 20), moved("/a", "/b", 30)];
        let b = traced("/b", &moves, None);
        assert_eq!(during(&b), [("/a", (Included(20), Excluded(30))), ("/a", (Unbounded, Excluded(10)))]);
    }
}
