//! `catch writes`: how many of the writes Catch archived can no longer show their change because
//! their session file is gone or cannot be opened, by agent and month. Catch keeps no
//! file contents (ADR-0001 §4), so `catch file --diff` and `--lines` read a change from the session
//! file that recorded it, while the agent keeps it.

use catch_domain::MonthWrites;
use catch_engine::file_history::WritesByMonth;
use catch_source::SourceAdapter;
use catch_store::Reader;
use serde::Serialize;

use crate::Outcome;
use crate::complete_reads::{CompleteRead, CompleteReads};

pub(crate) fn run(
    reader: &Reader,
    adapters: &[SourceAdapter],
    reads: &CompleteReads,
    json: bool,
) -> anyhow::Result<Outcome> {
    let found = catch_engine::file_history::writes_by_month(reader, adapters)?;
    let excluded = reader.excluded_dirs()?.len();
    if json {
        crate::json::print(&Counted::of(&found, excluded, reads.json()))?;
    } else {
        if let Some(none) = none_recorded(&found) {
            println!("{none}");
        }
        for month in &found.months {
            println!("{}", line(month));
        }
    }
    for notice in notices(&found, excluded) {
        eprintln!("catch: {notice}");
    }
    eprintln!("catch: {}", reads.notice());
    Ok(Outcome::of_list(found.months.is_empty()))
}

/// `catch writes --json`.
#[derive(Serialize)]
struct Counted<'a> {
    months: Vec<Month<'a>>,
    /// Writes in archived conversations or projects the user hid, not counted in any month.
    left_out: u32,
    /// Directories the user excluded: Catch keeps nothing from them, so it cannot count them.
    excluded_directories: usize,
    /// When a sync last read every file of each agent: how far an empty result can be trusted.
    sources: Vec<CompleteRead<'a>>,
}

#[derive(Serialize)]
struct Month<'a> {
    agent: &'a str,
    /// `2026-11`, in UTC; none for writes without a time.
    month: Option<&'a str>,
    writes: u32,
    /// In session files that are gone.
    gone: u32,
    /// In session files Catch cannot open.
    unopened: u32,
}

impl<'a> Counted<'a> {
    fn of(found: &'a WritesByMonth, excluded_directories: usize, sources: Vec<CompleteRead<'a>>) -> Self {
        let months = found.months.iter().map(|month| Month {
            agent: month.agent.as_str(),
            month: month.month.as_deref(),
            writes: month.writes,
            gone: month.gone,
            unopened: month.unopened,
        });
        Self { months: months.collect(), left_out: found.left_out, excluded_directories, sources }
    }
}

/// That there are no writes, when none was counted or left out: writes the app keeps out of sight
/// are counted in a notice, not denied.
fn none_recorded(found: &WritesByMonth) -> Option<&'static str> {
    let none = found.months.is_empty() && found.left_out == 0;
    none.then_some("your agents' write tools have recorded no writes yet")
}

/// `claude-code  2026-11  980 writes, 340 in session files that are gone`.
fn line(month: &MonthWrites) -> String {
    let mut text = format!(
        "{}  {}  {}",
        month.agent.as_str(),
        month.month.as_deref().unwrap_or("(no time)"),
        count(month.writes, "write", "writes")
    );
    if month.gone > 0 {
        let files = if month.gone == 1 { "a session file that is" } else { "session files that are" };
        text.push_str(&format!(", {} in {files} gone", month.gone));
    }
    if month.unopened > 0 {
        let files = if month.unopened == 1 { "a session file" } else { "session files" };
        text.push_str(&format!(", {} in {files} Catch cannot open", month.unopened));
    }
    text
}

fn count(n: u32, one: &str, many: &str) -> String {
    if n == 1 { format!("1 {one}") } else { format!("{n} {many}") }
}

/// What the counts leave out, and what a write whose session file is gone still has
/// (ADR-0015 §5).
fn notices(found: &WritesByMonth, excluded_dirs: usize) -> Vec<String> {
    let mut notices = Vec::new();
    if found.months.iter().any(|month| month.gone > 0) {
        notices.push(
            "catch file still lists a write whose session file is gone, but not its change: Catch keeps no file contents; if an agent moved a session file since the last sync, run catch sync and count again"
                .to_owned(),
        );
    }
    if found.months.iter().any(|month| month.unopened > 0) {
        notices
            .push("catch file --diff says why it cannot open a session file and what to do next".to_owned());
    }
    match found.left_out {
        0 => {}
        1 => {
            notices
                .push("1 write in an archived conversation or a project you hid is not counted".to_owned());
        }
        n => {
            notices.push(format!("{n} writes in archived conversations or projects you hid are not counted"));
        }
    }
    match excluded_dirs {
        0 => {}
        1 => notices.push(
            "writes in the directory you excluded are not counted: Catch keeps nothing from it".to_owned(),
        ),
        n => notices.push(format!(
            "writes in the {n} directories you excluded are not counted: Catch keeps nothing from them"
        )),
    }
    notices
}

#[cfg(test)]
mod tests {
    use catch_domain::AgentId;

    use super::*;

    fn month(month: Option<&str>, writes: u32, gone: u32, unopened: u32) -> MonthWrites {
        MonthWrites {
            agent: AgentId("claude-code".into()),
            month: month.map(str::to_owned),
            writes,
            gone,
            unopened,
        }
    }

    #[test]
    fn each_month_says_how_many_writes_are_in_session_files_gone_or_unopened() {
        assert_eq!(line(&month(Some("2026-12"), 1, 0, 0)), "claude-code  2026-12  1 write");
        assert_eq!(
            line(&month(Some("2026-11"), 980, 340, 0)),
            "claude-code  2026-11  980 writes, 340 in session files that are gone"
        );
        assert_eq!(
            line(&month(None, 3, 1, 1)),
            "claude-code  (no time)  3 writes, 1 in a session file that is gone, 1 in a session file Catch cannot open"
        );
    }

    #[test]
    fn writes_only_left_out_are_not_denied() {
        let found = |left_out| WritesByMonth { months: Vec::new(), left_out };
        assert_eq!(none_recorded(&found(0)), Some("your agents' write tools have recorded no writes yet"));
        assert_eq!(none_recorded(&found(1)), None);
    }

    #[test]
    fn notices_explain_what_is_lost_and_count_what_is_left_out() {
        let found = |months, left_out| WritesByMonth { months, left_out };
        assert!(notices(&found(vec![month(Some("2026-12"), 2, 0, 0)], 0), 0).is_empty());
        let lost = notices(&found(vec![month(Some("2026-11"), 2, 1, 1)], 1), 2);
        assert_eq!(lost.len(), 4, "{lost:?}");
        assert!(lost[0].starts_with("catch file still lists a write whose session file is gone"), "{lost:?}");
        assert_eq!(lost[2], "1 write in an archived conversation or a project you hid is not counted");
        assert_eq!(
            lost[3],
            "writes in the 2 directories you excluded are not counted: Catch keeps nothing from them"
        );
    }
}
