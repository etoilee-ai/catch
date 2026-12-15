//! How many writes each session file recorded, by month. A write's change is read
//! from the session file that recorded it, so it can be shown only while the agent keeps that
//! file; these counts measure how much of the history has lost its changes.

use catch_domain::{AgentId, SourceWrites, WriteSources};

use crate::search::SHOWN;
use crate::{Reader, Result};

/// Each session file's writes by month in UTC, those the app keeps out of sight apart.
pub(crate) fn write_sources_sql() -> String {
    format!(
        "SELECT w.agent, f.path, w.month,
           sum(CASE WHEN s.archived OR NOT ({SHOWN}) THEN 0 ELSE w.writes END),
           sum(CASE WHEN s.archived OR NOT ({SHOWN}) THEN w.writes ELSE 0 END)
         FROM (
           SELECT agent, session_id, file_id, strftime('%Y-%m', at / 1000, 'unixepoch') AS month,
             count(*) AS writes
           FROM idx.file_write GROUP BY agent, session_id, file_id, month
         ) w
         JOIN idx.visible_session s ON s.agent = w.agent AND s.session_id = w.session_id
         JOIN source_file f ON f.id = w.file_id
         GROUP BY w.file_id, w.month"
    )
}

impl Reader {
    /// How many writes each session file recorded in each month, counting those of archived
    /// conversations and hidden projects only as left out, as the app keeps them out of sight.
    pub fn write_sources(&self) -> Result<WriteSources> {
        let mut statement = self.conn.prepare(&write_sources_sql())?;
        let rows = statement.query_map([], |row| {
            let shown: i64 = row.get(3)?;
            let hidden: i64 = row.get(4)?;
            let source = SourceWrites {
                agent: AgentId(row.get(0)?),
                source: row.get(1)?,
                month: row.get(2)?,
                writes: u32::try_from(shown).unwrap_or(u32::MAX),
            };
            Ok((source, hidden))
        })?;
        let (mut sources, mut left_out) = (Vec::new(), 0u32);
        for row in rows {
            let (source, hidden) = row?;
            left_out = left_out.saturating_add(u32::try_from(hidden).unwrap_or(u32::MAX));
            if source.writes > 0 {
                sources.push(source);
            }
        }
        Ok(WriteSources { sources, left_out })
    }
}

#[cfg(test)]
mod tests {
    use catch_domain::{Event, FileRole, ParsedRecord, ProjectAssignment, ProjectEdit, WriteAction};

    use crate::query::tests::{index, record};
    use crate::{FileKey, Writer};

    // 2026-11-30T23:59:59Z and the next second, in milliseconds.
    const NOVEMBER: i64 = 1_796_083_199_000;
    const DECEMBER: i64 = NOVEMBER + 1_000;

    fn wrote(session: &str, at: Option<i64>) -> ParsedRecord {
        let event = Event::FileWritten { path: "/w/app/a.rs".into(), action: WriteAction::Modified };
        ParsedRecord { session_id: Some(session.into()), at, ..record(0, event) }
    }

    #[test]
    fn writes_count_by_session_file_and_month_and_those_out_of_sight_only_as_left_out() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let said =
            ParsedRecord { session_id: Some("s1".into()), ..record(1, Event::Prompt { text: "改".into() }) };
        let s1 =
            [said, wrote("s1", Some(NOVEMBER)), wrote("s1", Some(DECEMBER)), wrote("s1", Some(DECEMBER))];
        index(&mut writer, "/s1.jsonl", FileRole::Main, &s1);
        index(&mut writer, "/s1/subagents/a.jsonl", FileRole::Sidechain, &[wrote("s1", None)]);
        let said =
            ParsedRecord { session_id: Some("s2".into()), ..record(1, Event::Prompt { text: "藏".into() }) };
        index(&mut writer, "/s2.jsonl", FileRole::Main, &[said, wrote("s2", Some(DECEMBER))]);
        let said = ParsedRecord {
            session_id: Some("s3".into()),
            ..record(1, Event::Prompt { text: "归档".into() })
        };
        index(&mut writer, "/s3.jsonl", FileRole::Main, &[said, wrote("s3", Some(DECEMBER))]);
        writer.set_archived(FileKey { agent: "claude-code", path: "/s3.jsonl" }, true).unwrap();
        let hidden = ProjectAssignment::Project { root: "/w/secret".into() };
        writer.set_projects(&[("claude-code".into(), "s2".into(), hidden)]).unwrap();
        writer.edit_project("/w/secret", &ProjectEdit { hidden: true, ..Default::default() }).unwrap();

        let found = writer.reader().write_sources().unwrap();
        let mut sources: Vec<_> = found
            .sources
            .iter()
            .map(|source| (source.source.as_str(), source.month.as_deref(), source.writes))
            .collect();
        sources.sort_unstable();
        assert_eq!(
            sources,
            [
                ("/s1.jsonl", Some("2026-11"), 1),
                ("/s1.jsonl", Some("2026-12"), 2),
                ("/s1/subagents/a.jsonl", None, 1)
            ]
        );
        assert_eq!(found.left_out, 2);
    }
}
