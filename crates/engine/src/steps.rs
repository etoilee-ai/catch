//! The step the writer is on and how long it has run, so the app can say when sync is stuck. Time
//! is counted in ticks of a periodic timer rather than read from a clock: a timer thread does not
//! run while the computer sleeps and wakes once when it does, so sleep adds at most one tick, while
//! `Instant` includes the time asleep on some systems.
//! It also adds up the wall time each stage takes, for the log to say where a sync's time went; that
//! reads the clock, as it describes a finished sync rather than judging a step under way.

use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use catch_domain::{SyncStage, SyncStall};

/// How often the timer ticks.
pub(crate) const TICK: Duration = Duration::from_secs(5);
pub(crate) const TICKS_PER_MINUTE: u64 = 60 / TICK.as_secs();
/// A step that runs this many ticks, two minutes, counts as stuck.
pub(crate) const STALLED_AFTER: u64 = 2 * TICKS_PER_MINUTE;

#[derive(Default)]
pub(crate) struct Steps(Mutex<State>);

#[derive(Default)]
struct State {
    /// Ticks since the timer started.
    ticks: u64,
    /// `None` while the writer waits for work, which is never stuck.
    current: Option<Step>,
    /// The time spent in each stage since `take_spent` last cleared it, in the order first met.
    spent: Vec<(SyncStage, Duration)>,
}

struct Step {
    stage: SyncStage,
    agent: Option<String>,
    /// The tick the step began at.
    started: u64,
    /// The step was reported stuck, which happens once.
    reported: bool,
    /// When the step began, or its time was last counted, for [`Steps::take_spent`].
    since: Instant,
}

/// A step that has just run long enough to count as stuck.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Stalled {
    pub(crate) stage: SyncStage,
    pub(crate) agent: Option<String>,
}

impl Steps {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The writer begins `stage`, on the files of `agent` when it reads one agent's.
    pub(crate) fn begin(&self, stage: SyncStage, agent: Option<&str>) {
        let mut state = self.state();
        state.count_current();
        let started = state.ticks;
        let since = Instant::now();
        state.current =
            Some(Step { stage, agent: agent.map(str::to_owned), started, reported: false, since });
    }

    /// The writer waits for work.
    pub(crate) fn idle(&self) {
        let mut state = self.state();
        state.count_current();
        state.current = None;
    }

    /// The time spent in each stage since this was last taken, including the step under way. It
    /// is wall time, the computer's sleep included: it says where a sync's time went, not whether
    /// a step is stuck.
    pub(crate) fn take_spent(&self) -> Vec<(SyncStage, Duration)> {
        let mut state = self.state();
        state.count_current();
        std::mem::take(&mut state.spent)
    }

    /// One tick of the timer; returns the step that has just run long enough to be stuck.
    pub(crate) fn tick(&self) -> Option<Stalled> {
        let mut state = self.state();
        state.ticks += 1;
        let ticks = state.ticks;
        let step =
            state.current.as_mut().filter(|step| !step.reported && ticks - step.started >= STALLED_AFTER)?;
        step.reported = true;
        Some(Stalled { stage: step.stage, agent: step.agent.clone() })
    }

    /// The step the writer is stuck on, if it is.
    pub(crate) fn stall(&self, edits_waiting: bool) -> Option<SyncStall> {
        let state = self.state();
        let step = state.current.as_ref().filter(|step| step.reported)?;
        let minutes = (state.ticks - step.started) / TICKS_PER_MINUTE;
        Some(SyncStall {
            stage: step.stage,
            agent: step.agent.clone(),
            minutes: u32::try_from(minutes).unwrap_or(u32::MAX),
            edits_waiting,
        })
    }
}

impl State {
    /// Adds the time of the step under way to its stage and counts it from now on.
    fn count_current(&mut self) {
        let Some(step) = self.current.as_mut() else { return };
        let now = Instant::now();
        let elapsed = now.duration_since(step.since);
        step.since = now;
        let stage = step.stage;
        match self.spent.iter_mut().find(|(spent, _)| *spent == stage) {
            Some((_, total)) => *total += elapsed,
            None => self.spent.push((stage, elapsed)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_single_step_that_runs_two_minutes_is_stuck() {
        let steps = Steps::default();
        // Quick steps one after another, as a sync reads many files, are not stuck together.
        for _ in 0..3 {
            steps.begin(SyncStage::Read, Some("codex"));
            for _ in 1..STALLED_AFTER {
                assert_eq!(steps.tick(), None);
            }
        }
        // Waiting for work is never stuck.
        steps.idle();
        for _ in 0..2 * STALLED_AFTER {
            assert_eq!(steps.tick(), None);
        }
        assert_eq!(steps.stall(false), None);
    }

    #[test]
    fn the_time_of_each_stage_adds_up_until_it_is_taken() {
        let steps = Steps::default();
        steps.begin(SyncStage::Read, Some("codex"));
        std::thread::sleep(Duration::from_millis(20));
        steps.begin(SyncStage::Index, None);
        steps.begin(SyncStage::Read, Some("claude-code"));
        std::thread::sleep(Duration::from_millis(20));
        steps.idle();
        std::thread::sleep(Duration::from_millis(20));
        let spent = steps.take_spent();
        assert_eq!(
            spent.iter().map(|(stage, _)| *stage).collect::<Vec<_>>(),
            [SyncStage::Read, SyncStage::Index]
        );
        let read = spent[0].1;
        assert!(
            read >= Duration::from_millis(40) && read < Duration::from_secs(5),
            "waiting for work counts nowhere: {read:?}"
        );
        assert!(steps.take_spent().is_empty(), "taking starts the count again");
        // A step under way counts up to now, and on from there.
        steps.begin(SyncStage::Documents, None);
        assert_eq!(steps.take_spent()[0].0, SyncStage::Documents);
        assert_eq!(steps.take_spent()[0].0, SyncStage::Documents);
    }

    #[test]
    fn a_new_sync_counts_only_its_own_time() {
        let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let mut engine = crate::test_support::engine(data.path(), home.path());
        // A backup after the last sync is not this sync's time.
        engine.steps.begin(SyncStage::Backup, None);
        engine.steps.idle();
        engine.sync().unwrap();
        let stages: Vec<_> = engine.steps.take_spent().into_iter().map(|(stage, _)| stage).collect();
        assert!(!stages.contains(&SyncStage::Backup), "{stages:?}");
    }
}
