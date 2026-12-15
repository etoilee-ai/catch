//! How many conversations each project held over time, for the home page's activity chart and the
//! first run's counts.

use std::collections::BTreeMap;
use std::fmt::Write as _;

use catch_domain::{AgentActivity, AgentId, Millis, ProjectActivity};
use rusqlite::params_from_iter;
use rusqlite::types::Value;

use crate::search::SHOWN;
use crate::{Reader, Result};

impl Reader {
    /// For every project the list shows (unclassified conversations as `""`), per agent: how many
    /// conversations it holds, for each span how many of them had a message of their main thread
    /// in it, and how many had one in any span. Span `i` runs from `starts[i]` to the next start, the last one to `end`; the
    /// caller picks the boundaries, so days and months follow the user's calendar. Archived
    /// conversations and hidden projects are left out, as the project list leaves them out.
    pub fn project_activity(&self, starts: &[Millis], end: Millis) -> Result<Vec<ProjectActivity>> {
        let mut projects: BTreeMap<(String, String), AgentActivity> = BTreeMap::new();
        let mut stmt = self.conn.prepare(&format!(
            "SELECT s.project_id, s.agent, count(*) FROM idx.visible_session s
             WHERE s.project_id IS NOT NULL AND NOT s.archived AND {SHOWN}
             GROUP BY s.project_id, s.agent"
        ))?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
        for row in rows {
            let (project, agent, conversations): (String, String, u32) = row?;
            let activity = AgentActivity {
                agent: AgentId(agent.clone()),
                conversations,
                by_span: vec![0; starts.len()],
                in_spans: 0,
            };
            projects.insert((project, agent), activity);
        }
        if let Some(&first) = starts.first() {
            let (sql, values) = spans_query(starts);
            let active = |table: &str, main_only: &str| {
                format!(
                    "SELECT s.project_id, s.agent, s.session_id, {sql} AS span
                     FROM idx.visible_session s
                     JOIN idx.{table} m ON m.agent = s.agent AND m.session_id = s.session_id {main_only}
                     WHERE s.project_id IS NOT NULL AND NOT s.archived AND {SHOWN}
                       AND s.updated_at >= ?1 AND m.at >= ?1 AND m.at < ?2"
                )
            };
            // Each span's count, then (with no span) how many conversations all spans hold, both
            // from one pass over the messages.
            let mut stmt = self.conn.prepare(&format!(
                "WITH active AS MATERIALIZED ({} UNION {})
                 SELECT project_id, agent, span, count(*) FROM active GROUP BY project_id, agent, span
                 UNION ALL
                 SELECT project_id, agent, NULL, count(DISTINCT session_id) FROM active
                 GROUP BY project_id, agent",
                active("message", "AND m.sidechain = 0"),
                active("image_prompt", ""),
            ))?;
            let mut all = vec![Value::Integer(first), Value::Integer(end)];
            all.extend(values);
            let rows = stmt.query_map(params_from_iter(all), |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })?;
            for row in rows {
                let (project, agent, span, count): (String, String, Option<u32>, u32) = row?;
                let Some(activity) = projects.get_mut(&(project, agent)) else { continue };
                let cell = match span {
                    Some(span) => usize::try_from(span).ok().and_then(|span| activity.by_span.get_mut(span)),
                    None => Some(&mut activity.in_spans),
                };
                if let Some(cell) = cell {
                    *cell = count;
                }
            }
        }
        let mut activity: Vec<ProjectActivity> = Vec::new();
        for ((project, _), agent) in projects {
            match activity.last_mut() {
                Some(last) if last.project_id == project => last.agents.push(agent),
                _ => activity.push(ProjectActivity { project_id: project, agents: vec![agent] }),
            }
        }
        Ok(activity)
    }
}

/// Which span a message's time `m.at` falls in, as SQL: the index of the last start at or before
/// it. Its values follow the query's first two parameters.
fn spans_query(starts: &[Millis]) -> (String, Vec<Value>) {
    let mut sql = String::from("CASE");
    let mut values = Vec::new();
    for (index, next) in starts.iter().skip(1).enumerate() {
        let _ = write!(sql, " WHEN m.at < ?{} THEN {index}", values.len() + 3);
        values.push(Value::Integer(*next));
    }
    let _ = write!(sql, " ELSE {} END", starts.len() - 1);
    (sql, values)
}

#[cfg(test)]
mod tests {
    use catch_domain::{Event, FileRole, ParsedRecord, ProjectAssignment, ProjectEdit};

    use crate::query::tests::{cursor, record};
    use crate::{FileKey, Writer};

    /// Archives one main file of `agent`'s and indexes it as the engine would.
    fn index_for(writer: &mut Writer, agent: &str, path: &str, records: &[ParsedRecord]) {
        let lines = vec!["{}".to_owned(); records.len()];
        writer.append(FileKey { agent, path }, FileRole::Main, &cursor(), &lines, 1).unwrap();
        for work in writer.reader().pending_index_work().unwrap() {
            let parsed: Vec<(u64, ParsedRecord)> = (work.from_seq..).zip(records.iter().cloned()).collect();
            let next = work.from_seq + parsed.len() as u64;
            writer.apply_index(&work, &parsed, next).unwrap();
        }
    }

    fn said(session: &str, at: i64) -> ParsedRecord {
        ParsedRecord {
            session_id: Some(session.into()),
            ..record(at, Event::Prompt { text: "改一下".into() })
        }
    }

    #[test]
    fn each_span_counts_the_conversations_with_a_message_in_it_per_project_and_agent() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        // s1 has messages in both spans, s2 in the second only, s3 (Codex) in the first; s5 belongs
        // to a project the user hid.
        index_for(&mut writer, "claude-code", "/s1.jsonl", &[said("s1", 10), said("s1", 25)]);
        let sent_image =
            |at| ParsedRecord { session_id: Some("s2".into()), ..record(at, Event::ImagePrompt) };
        index_for(&mut writer, "claude-code", "/s2.jsonl", &[sent_image(21), sent_image(22)]);
        index_for(&mut writer, "codex", "/s3.jsonl", &[said("s3", 15)]);
        index_for(&mut writer, "claude-code", "/s5.jsonl", &[said("s5", 12)]);
        // Before the first span: counted in all but in no span.
        index_for(&mut writer, "claude-code", "/s6.jsonl", &[said("s6", 2)]);
        let app = ProjectAssignment::Project { root: "/work/app".into() };
        let hidden = ProjectAssignment::Project { root: "/work/secret".into() };
        writer
            .set_projects(&[
                ("claude-code".into(), "s1".into(), app.clone()),
                ("claude-code".into(), "s2".into(), app.clone()),
                ("codex".into(), "s3".into(), app.clone()),
                ("claude-code".into(), "s5".into(), hidden),
                ("claude-code".into(), "s6".into(), ProjectAssignment::Unclassified),
            ])
            .unwrap();
        writer.edit_project("/work/secret", &ProjectEdit { hidden: true, ..ProjectEdit::default() }).unwrap();

        let activity = writer.reader().project_activity(&[10, 20], 30).unwrap();
        assert_eq!(activity.len(), 2, "the hidden project is left out: {activity:?}");
        let unclassified = &activity[0];
        assert_eq!(unclassified.project_id, "");
        assert_eq!(
            (unclassified.agents[0].conversations, &unclassified.agents[0].by_span[..]),
            (1, &[0, 0][..])
        );
        let app = &activity[1];
        assert_eq!(app.project_id, "/work/app");
        let counts: Vec<(&str, u32, &[u32], u32)> = app
            .agents
            .iter()
            .map(|a| (a.agent.as_str(), a.conversations, &a.by_span[..], a.in_spans))
            .collect();
        // s1, active in both spans, counts in each but once in all.
        assert_eq!(counts, [("claude-code", 2, &[1, 2][..], 2), ("codex", 1, &[1, 0][..], 1)]);

        // No spans asked for: only how many conversations each agent holds.
        let totals = writer.reader().project_activity(&[], 30).unwrap();
        assert!(totals.iter().all(|p| p.agents.iter().all(|a| a.by_span.is_empty())));
        assert_eq!(totals[1].agents[0].conversations, 2);
    }
}
