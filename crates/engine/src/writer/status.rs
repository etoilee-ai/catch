//! User-visible status for completed imports and partial progress.

use std::time::{Duration, Instant};

use catch_domain::{Changes, SyncStage, SyncState, Unread};

use super::run::Loop;
use crate::runtime_log::{Details, Event, record, record_with};
use crate::{ReadFailure, SourceWatch, SyncProgress, SyncReport};

/// How often an import says the data changed. Each batch moves the progress the app shows, but
/// every announcement of data makes it read again whatever it shows of the conversations, which on
/// a large history competes with the import itself. The end of the sync announces the rest.
const DATA_EVERY: Duration = Duration::from_secs(5);

/// When an import last said its data changed.
#[derive(Default)]
pub(super) struct DataAnnouncements(Option<Instant>);

impl DataAnnouncements {
    /// Whether a batch finished at `now` says the data changed: the first does, then one at most
    /// every [`DATA_EVERY`].
    pub(super) fn due(&mut self, now: Instant) -> bool {
        let due = self.0.is_none_or(|last| now.saturating_duration_since(last) >= DATA_EVERY);
        if due {
            self.0 = Some(now);
        }
        due
    }
}

/// A sync that took this long says in the log where its time went.
const TIMED_AFTER: Duration = Duration::from_secs(10);

/// Logs where a finished sync's time went, stage by stage, when it took long enough to matter.
pub(super) fn record_timing(spent: &[(SyncStage, Duration)]) {
    if spent.iter().map(|(_, time)| *time).sum::<Duration>() >= TIMED_AFTER {
        record_with(Event::SyncTimed, &Details::timing(spent));
    }
}

pub(super) fn progress(progress: SyncProgress) -> SyncState {
    match progress {
        SyncProgress::Reading { done, total } => SyncState::Importing { done, total },
        SyncProgress::Reindexing { done, total } => SyncState::Reindexing { done, total },
    }
}

/// A sync that could not read some sources still finished: the rest is up to date, so the time
/// stays visible next to what was missed and what to do about it.
pub(super) fn completed(report: &SyncReport) -> SyncState {
    let at = now();
    let Some(first) = report.failures.first() else {
        record(Event::Synced);
        return SyncState::Synced { at };
    };
    record_with(Event::SourceReadFailed, &Details::read_failures(&report.failures));
    let unread = Unread {
        path: first.path.display().to_string(),
        agent: first.agent.as_str().to_owned(),
        agents: failing_agents(&report.failures),
        problem: first.problem.clone(),
        count: u32::try_from(report.failures.len()).unwrap_or(u32::MAX),
        quarantined: report.failures.iter().any(ReadFailure::isolated),
        retried: report.failures.iter().any(|failure| !failure.isolated()),
    };
    SyncState::SyncedWithErrors { at, unread }
}

/// Each agent with a failure once, in the order the sync met them.
fn failing_agents(failures: &[ReadFailure]) -> Vec<String> {
    let mut agents: Vec<String> = Vec::new();
    for failure in failures {
        let agent = failure.agent.as_str();
        if !agents.iter().any(|seen| seen == agent) {
            agents.push(agent.to_owned());
        }
    }
    agents
}

#[expect(clippy::cast_precision_loss, reason = "milliseconds since 1970 are exact in a double")]
fn now() -> f64 {
    catch_domain::clock::now() as f64
}

impl Loop<'_> {
    /// Tells the app when watching the agents' files stops or starts working again.
    pub(super) fn publish_watch(&self, watch: &SourceWatch) {
        let problem = watch.problem().map(catch_domain::WatchProblem::from);
        let Ok(mut current) = self.writer.watch_problem.lock() else {
            return;
        };
        if *current != problem {
            if problem.is_some() {
                record(Event::WatchFailed);
            }
            *current = problem;
            drop(current);
            self.shell.changed(Changes::WATCH);
        }
    }
}

#[cfg(test)]
mod data_tests {
    use super::*;

    #[test]
    fn an_import_says_its_data_changed_with_the_first_batch_then_every_few_seconds() {
        let start = Instant::now();
        let mut data = DataAnnouncements::default();
        let at = |seconds: f64| start + Duration::from_secs_f64(seconds);
        let due: Vec<bool> =
            [0.0, 0.5, 4.9, 5.0, 6.0, 9.9, 10.1].into_iter().map(|t| data.due(at(t))).collect();
        assert_eq!(due, [true, false, false, true, false, false, true]);
    }
}
