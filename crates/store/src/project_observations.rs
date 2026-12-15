use catch_domain::{Observation, ObservationStatus};
use rusqlite::{OptionalExtension, params};

use crate::archive::corrupt;
use crate::{Reader, Result, Writer};

impl Reader {
    pub fn observation(&self, cwd: &str) -> Result<Option<Observation>> {
        let data: Option<String> = self
            .conn
            .query_row("SELECT data FROM observation WHERE cwd = ?1", [cwd], |row| row.get(0))
            .optional()?;
        data.map(|json| serde_json::from_str(&json).map_err(corrupt)).transpose()
    }

    /// Archived observations containing facts about the exact same ancestor directory.
    pub fn observations_with_level(&self, dir: &str) -> Result<Vec<Observation>> {
        let mut statement = self.conn.prepare(
            "SELECT data FROM observation
             WHERE EXISTS (SELECT 1 FROM json_each(observation.data, '$.levels') AS level
                           WHERE json_extract(level.value, '$.dir') = ?1)",
        )?;
        statement
            .query_map([dir], |row| row.get::<_, String>(0))?
            .map(|row| serde_json::from_str(&row?).map_err(corrupt))
            .collect()
    }

    /// Resolved observations that recorded a repository's remote.
    pub fn observations_with_remote(&self) -> Result<Vec<Observation>> {
        let mut statement = self.conn.prepare(
            "SELECT data FROM observation
             WHERE status = 'resolved'
               AND EXISTS (SELECT 1 FROM json_each(observation.data, '$.levels') AS level
                           WHERE json_extract(level.value, '$.remote') IS NOT NULL)",
        )?;
        statement
            .query_map([], |row| row.get::<_, String>(0))?
            .map(|row| serde_json::from_str(&row?).map_err(corrupt))
            .collect()
    }

    /// The project a conversation is in now, if it is grouped at all.
    pub fn session_project(&self, agent: &str, session_id: &str) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row(
                "SELECT project_id FROM idx.session WHERE agent = ?1 AND session_id = ?2",
                params![agent, session_id],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten())
    }

    /// Confirmed repositories still to be read once more for their remote.
    pub fn remote_pending(&self) -> Result<Vec<String>> {
        let mut statement = self.conn.prepare("SELECT cwd FROM remote_pending")?;
        statement.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<_>>().map_err(Into::into)
    }

    pub fn project_identity_moves(&self) -> Result<Vec<(String, String)>> {
        let mut statement = self.conn.prepare("SELECT from_root, to_root FROM pending_project_identity")?;
        statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()
            .map_err(Into::into)
    }
}

impl Writer {
    /// A read of the repository at `cwd` for its remote failed; returns how often it has.
    pub fn fail_remote_read(&mut self, cwd: &str) -> Result<u32> {
        Ok(self.conn_mut().query_row(
            "UPDATE remote_pending SET failures = failures + 1 WHERE cwd = ?1 RETURNING failures",
            [cwd],
            |row| row.get(0),
        )?)
    }

    /// The repository at `cwd` was read for its remote, or never will be.
    pub fn finish_remote_pending(&mut self, cwd: &str) -> Result<()> {
        self.conn_mut().execute("DELETE FROM remote_pending WHERE cwd = ?1", [cwd])?;
        Ok(())
    }

    /// Records an observation that was not read from disk just now, such as one recovered from
    /// history: a confirmed repository without its remote is listed to be read for it.
    pub fn put_observation(&mut self, observation: &Observation, observed_at: i64) -> Result<()> {
        self.put(observation, observed_at, None, true)
    }

    /// The confirmed facts and their decision migration intent commit in archive.db together. The
    /// observation was read from disk just now, remote included, so nothing is left to read.
    pub fn put_observation_with_move(
        &mut self,
        observation: &Observation,
        observed_at: i64,
        transition: Option<(&str, &str)>,
    ) -> Result<()> {
        self.put(observation, observed_at, transition, false)
    }

    fn put(
        &mut self,
        observation: &Observation,
        observed_at: i64,
        transition: Option<(&str, &str)>,
        unread: bool,
    ) -> Result<()> {
        let data = serde_json::to_string(observation).map_err(corrupt)?;
        let status = match observation.status {
            ObservationStatus::Resolved => "resolved",
            ObservationStatus::Missing => "missing",
            ObservationStatus::PermissionDenied => "permission_denied",
        };
        let tx = self.conn_mut().transaction()?;
        tx.execute(
            "INSERT INTO observation (cwd, status, observed_at, data) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (cwd) DO UPDATE SET status = ?2, observed_at = ?3, data = ?4",
            params![observation.cwd, status, observed_at, data],
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO pending_observation_grouping (cwd) VALUES (?1)",
            [&observation.cwd],
        )?;
        let repository = observation.status == ObservationStatus::Resolved
            && observation.levels.iter().any(|level| level.git.is_some());
        // A fresh read that could not read the config leaves the remote unknown, as does a record
        // that was not read from disk at all.
        let unknown = unread || observation.levels.iter().any(|level| level.remote_unread.is_some());
        if unknown && repository && observation.levels.iter().all(|level| level.remote.is_none()) {
            tx.execute("INSERT OR IGNORE INTO remote_pending (cwd) VALUES (?1)", [&observation.cwd])?;
        } else {
            tx.execute("DELETE FROM remote_pending WHERE cwd = ?1", [&observation.cwd])?;
        }
        if let Some((from, to)) = transition {
            tx.execute(
                "INSERT INTO pending_project_identity (from_root, to_root) VALUES (?1, ?2)
                 ON CONFLICT (from_root) DO UPDATE SET to_root = excluded.to_root",
                params![from, to],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Acknowledged only after the idempotent settings write commits in settings.db.
    pub fn finish_project_identity_move(&mut self, from: &str, to: &str) -> Result<()> {
        self.conn().execute(
            "DELETE FROM pending_project_identity WHERE from_root = ?1 AND to_root = ?2",
            params![from, to],
        )?;
        Ok(())
    }

    /// The conversations in these working directories are grouped again by a later pass, as their
    /// directories are still being read and have no observation to group by yet.
    pub fn defer_observation_grouping(&mut self, cwds: &[String]) -> Result<()> {
        if cwds.is_empty() {
            return Ok(());
        }
        let tx = self.conn_mut().transaction()?;
        {
            let mut statement =
                tx.prepare("INSERT OR IGNORE INTO pending_observation_grouping (cwd) VALUES (?1)")?;
            for cwd in cwds {
                statement.execute([cwd])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// The index assignment has committed for every conversation in these working directories.
    /// An interrupted acknowledgment can only repeat an idempotent grouping pass.
    pub fn finish_observation_grouping(&mut self, cwds: &[String]) -> Result<()> {
        if cwds.is_empty() {
            return Ok(());
        }
        let tx = self.conn_mut().transaction()?;
        {
            let mut statement = tx.prepare("DELETE FROM pending_observation_grouping WHERE cwd = ?1")?;
            for cwd in cwds {
                statement.execute([cwd])?;
            }
        }
        tx.commit()?;
        Ok(())
    }
}
