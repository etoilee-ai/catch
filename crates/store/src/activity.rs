//! When each conversation had messages going back and forth, for the projects page's timeline.

use catch_domain::{ActiveSpan, AgentId, Millis, SessionActivity};
use rusqlite::params;

use crate::{Reader, Result};

/// A silence longer than this ends one span of activity and starts the next. A reply follows its
/// prompt within minutes and the agent's tool calls fill the time between, so a longer quiet means
/// the user stepped away and came back.
pub const ACTIVITY_GAP: Millis = 5 * 60 * 1000;

impl Reader {
    /// Activity intersecting `[since, until)` in one project, or all projects. Five minutes of
    /// edge context keep spans crossing a boundary continuous without reading intervening months.
    pub fn activity_window(
        &self,
        since: Millis,
        until: Millis,
        project: Option<&str>,
    ) -> Result<Vec<SessionActivity>> {
        let timed = |table: &str, main: &str| {
            format!(
                "SELECT s.agent, s.session_id, m.at FROM scoped s
             JOIN idx.{table} m ON m.agent = s.agent AND m.session_id = s.session_id {main}
             WHERE m.at >= ?4 AND m.at < ?5"
            )
        };
        let mut stmt = self.conn.prepare(&format!(
            "WITH scoped AS MATERIALIZED (
               SELECT agent, session_id FROM idx.visible_session
               WHERE updated_at >= ?1 AND started_at < ?2
                 AND (?3 IS NULL OR coalesce(project_id, '') = ?3))
             {} UNION ALL {} UNION ALL {} ORDER BY 1, 2, 3",
            timed("message", "AND m.sidechain = 0"),
            timed("image_prompt", ""),
            timed("tool_call", "AND m.sidechain = 0"),
        ))?;
        let rows = stmt.query_map(
            params![
                since,
                until,
                project,
                since.saturating_sub(ACTIVITY_GAP),
                until.saturating_add(ACTIVITY_GAP),
            ],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        activity_spans(rows, since, Some(until))
    }

    /// Each conversation's spans of activity that end at or after `since`, oldest first: its
    /// messages and tool calls, grouped wherever they are no more than [`ACTIVITY_GAP`] apart.
    /// Subagents' sidechains are left out; they are part of a turn the main thread already spans.
    pub fn activity(&self, since: Millis) -> Result<Vec<SessionActivity>> {
        // Driven from the recently active sessions, so the message index narrows each lookup.
        let mut stmt = self.conn.prepare(
            "SELECT s.agent, s.session_id, m.at FROM idx.visible_session s
             JOIN idx.message m ON m.agent = s.agent AND m.session_id = s.session_id AND m.sidechain = 0
             WHERE s.updated_at >= ?1 AND m.at IS NOT NULL
             UNION ALL
             SELECT s.agent, s.session_id, i.at FROM idx.visible_session s
             JOIN idx.image_prompt i ON i.agent = s.agent AND i.session_id = s.session_id
             WHERE s.updated_at >= ?1 AND i.at IS NOT NULL
             UNION ALL
             SELECT s.agent, s.session_id, t.at FROM idx.visible_session s
             JOIN idx.tool_call t ON t.agent = s.agent AND t.session_id = s.session_id AND t.sidechain = 0
             WHERE s.updated_at >= ?1 AND t.at IS NOT NULL
             ORDER BY 1, 2, 3",
        )?;
        let rows = stmt.query_map(params![since], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, Millis>(2)?))
        })?;
        activity_spans(rows, since, None)
    }
}

fn activity_spans(
    rows: impl Iterator<Item = rusqlite::Result<(String, String, Millis)>>,
    since: Millis,
    until: Option<Millis>,
) -> Result<Vec<SessionActivity>> {
    let mut sessions: Vec<SessionActivity> = Vec::new();
    for row in rows {
        let (agent, session_id, at) = row?;
        let same = sessions.last().is_some_and(|s| s.agent.as_str() == agent && s.session_id == session_id);
        if !same {
            sessions.push(SessionActivity { agent: AgentId(agent), session_id, spans: Vec::new() });
        }
        let spans = &mut sessions.last_mut().expect("pushed above").spans;
        match spans.last_mut() {
            Some(span) if at - span.end <= ACTIVITY_GAP => span.end = at,
            _ => spans.push(ActiveSpan { start: at, end: at }),
        }
    }
    for session in &mut sessions {
        session.spans.retain(|span| span.end >= since && until.is_none_or(|end| span.start < end));
    }
    sessions.retain(|session| !session.spans.is_empty());
    Ok(sessions)
}

#[cfg(test)]
mod tests {
    use catch_domain::{ActiveSpan, Event, FileRole};

    use super::ACTIVITY_GAP;
    use crate::Writer;
    use crate::query::tests::{index, record};

    #[test]
    fn a_long_silence_splits_a_conversation_into_spans_and_tool_calls_fill_a_turn() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let tool = Event::ToolCall { name: "Bash".into(), target: None, writes: None };
        let gap = ACTIVITY_GAP;
        index(
            &mut writer,
            "/s1.jsonl",
            FileRole::Main,
            &[
                record(1_000, Event::Prompt { text: "改一下".into() }),
                // The tool calls keep a turn that runs longer than the gap in one span.
                record(1_000 + gap, tool.clone()),
                record(1_000 + 2 * gap, Event::Reply { text: "改好了".into() }),
                // The user came back after a longer silence: a new span.
                record(1_000 + 4 * gap, Event::Prompt { text: "再跑一下测试".into() }),
                record(1_000 + 4 * gap + 10, Event::Reply { text: "通过".into() }),
            ],
        );
        index(
            &mut writer,
            "/s1/subagents/agent-a.jsonl",
            FileRole::Sidechain,
            &[record(1_000 + 3 * gap, Event::Prompt { text: "子任务".into() })],
        );
        let activity = writer.reader().activity(0).unwrap();
        assert_eq!(activity.len(), 1);
        assert_eq!(
            activity[0].spans,
            vec![
                ActiveSpan { start: 1_000, end: 1_000 + 2 * gap },
                ActiveSpan { start: 1_000 + 4 * gap, end: 1_000 + 4 * gap + 10 },
            ]
        );
        // Spans that ended before the window are left out; the conversation is still listed by
        // its later span.
        let later = writer.reader().activity(1_000 + 3 * gap).unwrap();
        assert_eq!(later[0].spans, vec![ActiveSpan { start: 1_000 + 4 * gap, end: 1_000 + 4 * gap + 10 }]);
    }
    #[test]
    fn a_historical_window_bounds_events_and_project_without_losing_crossing_spans() {
        use catch_domain::{ParsedRecord, ProjectAssignment};
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let day = 24 * 60 * 60 * 1000;
        let (since, until, half_gap) = (2 * day, 3 * day, ACTIVITY_GAP / 2);
        let said = |id: &str, at| ParsedRecord {
            session_id: Some(id.into()),
            ..record(at, Event::Prompt { text: "window".into() })
        };
        let times = [since - half_gap, since + half_gap, until - half_gap, until + half_gap, 100 * day];
        let mut records: Vec<_> = times.iter().map(|&at| said("s1", at)).collect();
        records[0].events = vec![Event::ImagePrompt];
        records[2].events = vec![Event::ToolCall { name: "Bash".into(), target: None, writes: None }];
        index(&mut writer, "/s1.jsonl", FileRole::Main, &records);
        index(
            &mut writer,
            "/s1/subagents/agent-a.jsonl",
            FileRole::Sidechain,
            &[said("s1", since + day / 2)],
        );
        index(&mut writer, "/s2.jsonl", FileRole::Main, &[said("s2", 100 * day)]);
        index(&mut writer, "/s3.jsonl", FileRole::Main, &[said("s3", since + 1)]);
        writer
            .set_projects(&[
                ("claude-code".into(), "s1".into(), ProjectAssignment::Project { root: "/work/app".into() }),
                ("claude-code".into(), "s2".into(), ProjectAssignment::Project { root: "/work/app".into() }),
                ("claude-code".into(), "s3".into(), ProjectAssignment::Unclassified),
            ])
            .unwrap();
        let found = writer.reader().activity_window(since, until, Some("/work/app")).unwrap();
        assert_eq!(found.len(), 1, "later conversations and other projects stay outside the read");
        assert_eq!(found[0].session_id, "s1");
        assert_eq!(
            found[0].spans,
            vec![
                ActiveSpan { start: since - half_gap, end: since + half_gap },
                ActiveSpan { start: until - half_gap, end: until + half_gap },
            ],
            "both edge crossings survive, but the later activity of this same session is excluded"
        );
        let unclassified = writer.reader().activity_window(since, until, Some("")).unwrap();
        assert_eq!(unclassified.len(), 1);
        assert_eq!(unclassified[0].session_id, "s3");
        assert_eq!(writer.reader().activity_window(since, until, None).unwrap().len(), 2);
        drop(writer);
        dir.close().unwrap();
    }
}
