#[cfg(unix)]
use std::sync::atomic::Ordering;
use std::sync::{Arc, atomic::AtomicBool};

/// ctrlc dispatches termination on an ordinary thread, where breadcrumb IO is safe even while
/// the sync thread is stalled. Raw signal handlers must never take the engine's mutexes.
#[cfg(unix)]
pub(super) fn install(engine: &catch_engine::Engine, stopped: Arc<AtomicBool>) -> anyhow::Result<()> {
    let quit = engine.quit_handle();
    ctrlc::set_handler(move || {
        stopped.store(true, Ordering::SeqCst);
        quit();
    })?;
    Ok(())
}

#[cfg(not(unix))]
pub(super) fn install(_engine: &catch_engine::Engine, _stopped: Arc<AtomicBool>) -> anyhow::Result<()> {
    Ok(())
}

#[cfg(all(test, unix))]
#[path = "shutdown_tests.rs"]
mod tests;
