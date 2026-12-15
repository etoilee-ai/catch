//! The time Catch reads, in milliseconds since 1970. Only the development server moves it, so a
//! fixture's turns happen at the moment the design's screens pin the browser to (ADR-0013); the
//! app never does.

use std::sync::atomic::{AtomicI64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::Millis;

/// How far Catch's clock is ahead of the system's.
static AHEAD: AtomicI64 = AtomicI64::new(0);

pub fn now() -> Millis {
    system_now().saturating_add(AHEAD.load(Ordering::Relaxed))
}

/// Makes it `at` now; the clock runs on from there. For `catch-dev-server` only.
pub fn set_for_development(at: Millis) {
    AHEAD.store(at.saturating_sub(system_now()), Ordering::Relaxed);
}

fn system_now() -> Millis {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| Millis::try_from(since.as_millis()).unwrap_or(Millis::MAX))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_moved_clock_runs_on_from_where_it_was_set() {
        let design = 1_795_394_280_000;
        set_for_development(design);
        let first = now();
        assert!((design..design + 1_000).contains(&first), "{first}");
        std::thread::sleep(std::time::Duration::from_millis(5));
        assert!(now() > first);
    }
}
