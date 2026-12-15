//! Indexing a file's archived records in one transaction, one record at a time: what the whole
//! run of records decides (its conversation, whether that ran in an excluded directory, its time
//! span) is learned first, so the records themselves need not be held together.

use catch_domain::{Event, FileRole, ParsedRecord};
use rusqlite::{OptionalExtension, Transaction, params};

use super::{IndexWork, Row, forget_indexed, forget_session_rows, refresh_archived, refresh_session};
use crate::archive::corrupt;
use crate::{Result, StoreError, Writer, purge};

/// What a run of a file's records says as a whole, learned from them in order before any of them
/// is indexed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexFacts {
    /// The conversation the first record that names one belongs to.
    pub session_id: Option<String>,
    /// The first working directory a record names.
    pub cwd: Option<String>,
    pub first_at: Option<i64>,
    pub last_at: Option<i64>,
    /// Proved (previous, corrected) prompt-choice keys.
    pub prompt_aliases: Vec<(String, String)>,
    /// The record after the last one learned.
    pub next_seq: u64,
}

impl IndexFacts {
    /// Nothing learned yet of the records `work` indexes.
    pub fn new(work: &IndexWork) -> Self {
        Self {
            session_id: None,
            cwd: None,
            first_at: None,
            last_at: None,
            prompt_aliases: Vec::new(),
            next_seq: work.from_seq,
        }
    }

    /// Adds the next record, in order.
    pub fn learn(&mut self, seq: u64, record: &ParsedRecord) {
        if self.session_id.is_none() {
            self.session_id.clone_from(&record.session_id);
        }
        if self.cwd.is_none() {
            self.cwd.clone_from(&record.cwd);
        }
        if let Some(at) = record.at {
            self.first_at = Some(self.first_at.map_or(at, |first| first.min(at)));
            self.last_at = Some(self.last_at.map_or(at, |last| last.max(at)));
        }
        self.next_seq = seq + 1;
    }
}

impl Writer {
    /// Writes the events of `records` (with their sequence numbers) for one file and moves its
    /// progress to `next_seq`.
    pub fn apply_index(
        &mut self,
        work: &IndexWork,
        records: &[(u64, ParsedRecord)],
        next_seq: u64,
    ) -> Result<()> {
        self.apply_index_with_prompt_aliases(work, records, next_seq, &[])
    }

    /// Writes events and proved (previous, corrected) prompt-choice keys from the same records.
    pub fn apply_index_with_prompt_aliases(
        &mut self,
        work: &IndexWork,
        records: &[(u64, ParsedRecord)],
        next_seq: u64,
        prompt_aliases: &[(String, String)],
    ) -> Result<()> {
        let mut facts = IndexFacts::new(work);
        for (seq, record) in records {
            facts.learn(*seq, record);
        }
        facts.next_seq = next_seq;
        facts.prompt_aliases = prompt_aliases.to_vec();
        self.index(work, &facts, |rows| records.iter().try_for_each(|(seq, record)| rows.add(*seq, record)))
    }

    /// Indexes the archived records `facts` was learned from, reading and parsing them again one
    /// at a time. A parse error or panic leaves the index as it was.
    pub fn index_archive<E: From<StoreError>>(
        &mut self,
        work: &IndexWork,
        facts: &IndexFacts,
        mut parse: impl FnMut(&str) -> std::result::Result<ParsedRecord, E>,
    ) -> std::result::Result<(), E> {
        self.index(work, facts, |rows| {
            let seqs = work.from_seq..facts.next_seq;
            crate::archive::each_record(rows.tx, work.file_id, work.version, seqs, |seq, record| {
                rows.add(seq, &parse(record)?).map_err(E::from)
            })
        })
    }

    fn index<E: From<StoreError>>(
        &mut self,
        work: &IndexWork,
        facts: &IndexFacts,
        write_rows: impl FnOnce(&Rows<'_>) -> std::result::Result<(), E>,
    ) -> std::result::Result<(), E> {
        let tx = self.conn_mut().transaction().map_err(StoreError::from)?;
        let session_id = work.session_id.clone().or_else(|| facts.session_id.clone());
        // Records the archive took before their conversation was known to be excluded, such as
        // a sub-agent's thread read before the file that names the working directory, are
        // deleted here instead of ever being shown. This comes before a new version's reset, so
        // the exclusion sees the old version's prompts and has their search terms merged away.
        if let Some(dir) = purge::exclusion(&tx, &work.agent, session_id.as_deref(), facts.cwd.as_deref())? {
            purge::exclude(&tx, work.file_id, &work.agent, session_id.as_deref(), &dir)?;
            tx.commit().map_err(StoreError::from)?;
            return Ok(());
        }
        let forgotten = if work.reset { forget_indexed(&tx, work.file_id)? } else { None };
        if let Some(session_id) = &session_id {
            let sidechain = work.role == FileRole::Sidechain;
            let previous = start_session(&tx, work, session_id, sidechain)?;
            write_rows(&Rows { tx: &tx, work, session_id, sidechain })?;
            finish_session(&tx, work, session_id, sidechain, previous, &facts.prompt_aliases)?;
        }
        tx.execute(
            "INSERT INTO idx.file_progress (file_id, version, next_seq, session_id, first_record_at, last_record_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT (file_id) DO UPDATE SET version = ?2, next_seq = ?3, session_id = ?4,
               first_record_at = CASE WHEN ?7 THEN ?5 ELSE min(coalesce(first_record_at, ?5), coalesce(?5, first_record_at)) END,
               last_record_at = CASE WHEN ?7 THEN ?6 ELSE max(coalesce(last_record_at, ?6), coalesce(?6, last_record_at)) END",
            params![work.file_id, work.version, i64::try_from(facts.next_seq).map_err(corrupt)?, session_id,
                facts.first_at, facts.last_at, work.reset],
        )
        .map_err(StoreError::from)?;
        if let Some(session_id) = &session_id {
            refresh_archived(&tx, &work.agent, session_id)?;
        }
        // The new version may hold none of the old one's records, as when the archive dropped the
        // file and the agent no longer keeps it. The file's progress no longer names the old
        // conversation here, so what is derived from its other files leaves this one out.
        if let Some(old) = forgotten.filter(|old| session_id.as_ref() != Some(old)) {
            forget_session_rows(&tx, &work.agent, &old)?;
        }
        tx.commit().map_err(StoreError::from)?;
        Ok(())
    }
}

/// Writes one file's records into its conversation's index rows.
struct Rows<'a> {
    tx: &'a Transaction<'a>,
    work: &'a IndexWork,
    session_id: &'a str,
    sidechain: bool,
}

impl Rows<'_> {
    fn add(&self, seq: u64, record: &ParsedRecord) -> Result<()> {
        let row = Row {
            tx: self.tx,
            work: self.work,
            session_id: self.session_id,
            seq: i64::try_from(seq).map_err(corrupt)?,
            sidechain: self.sidechain,
        };
        if !self.sidechain {
            row.session_facts(record)?;
        }
        let input =
            crate::input_receipts::resolve(self.tx, &self.work.agent, self.session_id, &record.input)?;
        if !record.input.is_legacy()
            || record.events.iter().any(|event| matches!(event, Event::Prompt { .. } | Event::ImagePrompt))
        {
            crate::input_provenance::index(self.tx, self.work.file_id, row.seq, &input)?;
        }
        for event in &record.events {
            if matches!(event, Event::Prompt { .. } | Event::ImagePrompt) && !input.admits_prompt() {
                continue;
            }
            if matches!(event, Event::SessionTitle { .. })
                && record.session_id.as_deref() != Some(self.session_id)
            {
                continue;
            }
            row.event(event, record)?;
        }
        Ok(())
    }
}

/// Makes the session ready for the file's rows; returns its working directory and project when
/// this file replays it from its start, for [`finish_session`] to keep the project.
fn start_session(
    tx: &Transaction<'_>,
    work: &IndexWork,
    session_id: &str,
    sidechain: bool,
) -> Result<Option<(Option<String>, Option<String>)>> {
    tx.execute(
        "INSERT INTO idx.session (agent, session_id) VALUES (?1, ?2) ON CONFLICT DO NOTHING",
        params![work.agent, session_id],
    )?;
    // Indexing keeps a session's first working directory and branch. When every main file
    // of the session is read again from its start (as after a new parser version), the first
    // of them sets those facts afresh, in its own transaction: a replay that fails keeps the
    // old facts, and readers never see the session without them. A file read again while
    // another main file of the session stays indexed adds to the facts as indexing does.
    let first_replayed: bool = work.reset
        && !sidechain
        && tx.query_row(
            "SELECT NOT EXISTS (SELECT 1 FROM idx.file_progress p JOIN source_file f ON f.id = p.file_id
               WHERE f.agent = ?1 AND p.session_id = ?2 AND f.role = 'main' AND p.file_id != ?3
                 AND p.version = f.version)",
            params![work.agent, session_id, work.file_id],
            |row| row.get(0),
        )?;
    if !first_replayed {
        return Ok(None);
    }
    let previous: Option<(Option<String>, Option<String>)> = tx
        .query_row(
            "SELECT cwd, project_id FROM idx.session WHERE agent = ?1 AND session_id = ?2",
            params![work.agent, session_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    tx.execute(
        "UPDATE idx.session SET cwd = NULL, git_branch = NULL, agent_version = NULL,
         repository_url = NULL, forked_from = NULL
         WHERE agent = ?1 AND session_id = ?2",
        params![work.agent, session_id],
    )?;
    Ok(previous)
}

fn finish_session(
    tx: &Transaction<'_>,
    work: &IndexWork,
    session_id: &str,
    sidechain: bool,
    previous: Option<(Option<String>, Option<String>)>,
    prompt_aliases: &[(String, String)],
) -> Result<()> {
    // The session keeps its project while its working directory is the same; otherwise
    // grouping places it again.
    if let Some((cwd, project)) = previous {
        tx.execute(
            "UPDATE idx.session SET project_id = CASE WHEN cwd IS ?3 THEN ?4 ELSE NULL END
             WHERE agent = ?1 AND session_id = ?2",
            params![work.agent, session_id, cwd, project],
        )?;
    }
    if !sidechain && !prompt_aliases.is_empty() {
        let mut insert = tx.prepare_cached(
            "INSERT OR IGNORE INTO idx.prompt_choice_alias
             (file_id, previous_key, corrected_key) VALUES (?1, ?2, ?3)",
        )?;
        for (previous, corrected) in prompt_aliases {
            insert.execute(params![work.file_id, previous, corrected])?;
        }
    }
    refresh_session(tx, &work.agent, session_id)
}

#[cfg(test)]
mod tests {
    use catch_domain::{Cursor, Fingerprint};

    use super::*;
    use crate::FileKey;

    const KEY: FileKey<'static> = FileKey { agent: "claude-code", path: "/s.jsonl" };

    /// Records are `session prompt`, `-` for a record that names no conversation.
    fn parse(record: &str) -> ParsedRecord {
        let (session, prompt) = record.split_once(' ').unwrap();
        ParsedRecord {
            session_id: (session != "-").then(|| session.to_owned()),
            at: Some(1000),
            events: vec![Event::Prompt { text: prompt.to_owned() }],
            ..Default::default()
        }
    }

    fn learned(writer: &Writer, work: &IndexWork) -> IndexFacts {
        let mut facts = IndexFacts::new(work);
        writer
            .reader()
            .each_record(work.file_id, work.version, work.from_seq, |seq, record| -> Result<()> {
                facts.learn(seq, &parse(record));
                Ok(())
            })
            .unwrap();
        facts
    }

    /// The archive is read one record at a time, yet the conversation the last record names still
    /// holds the records before it, and a record that fails to parse leaves nothing indexed.
    #[test]
    fn indexing_from_the_archive_learns_from_every_record_and_writes_all_or_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let fingerprint = Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 };
        let cursor = Cursor { offset: 1, fingerprint, size: 1, modified: 0, compressed: false };
        let records = ["- first".to_owned(), "- second".to_owned(), "s1 third".to_owned()];
        writer.append(KEY, FileRole::Main, &cursor, &records, 1).unwrap();
        let work = writer.reader().pending_index_work().unwrap().remove(0);
        let facts = learned(&writer, &work);
        assert_eq!((facts.session_id.as_deref(), facts.next_seq), (Some("s1"), 3));

        let failed = writer.index_archive(&work, &facts, |record| {
            if record.starts_with("s1") {
                Err(StoreError::Corrupt("unparsable".into()))
            } else {
                Ok(parse(record))
            }
        });
        assert!(failed.is_err());
        assert_eq!(writer.reader().pending_index_work().unwrap(), std::slice::from_ref(&work));
        assert!(writer.reader().session(KEY.agent, "s1").unwrap().is_none());

        writer.index_archive(&work, &facts, |record| Ok::<_, StoreError>(parse(record))).unwrap();
        assert!(writer.reader().pending_index_work().unwrap().is_empty());
        assert_eq!(writer.reader().session(KEY.agent, "s1").unwrap().unwrap().turn_count, 3);
        drop(writer);
        dir.close().unwrap();
    }
}
