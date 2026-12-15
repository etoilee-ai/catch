//! A permit covers the whole connection, including an idle SSE stream, and releases on unwind.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

pub const MAX_CONNECTIONS: usize = 32;

#[derive(Default)]
pub struct Connections(Arc<AtomicUsize>);

pub struct Permit(Arc<AtomicUsize>);

impl Connections {
    pub fn take(&self) -> Option<Permit> {
        self.0
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |active| {
                (active < MAX_CONNECTIONS).then_some(active + 1)
            })
            .ok()
            .map(|_| Permit(Arc::clone(&self.0)))
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn admission_is_bounded_and_recovers_after_completion_and_unwind() {
        let connections = Connections::default();
        let mut active: Vec<_> = (0..MAX_CONNECTIONS).map(|_| connections.take().unwrap()).collect();
        assert!(connections.take().is_none());
        drop(active.pop());
        let permit = connections.take().unwrap();
        assert!(connections.take().is_none());
        let joined = std::thread::spawn(move || {
            let _permit = permit;
            panic!("connection failed");
        })
        .join();
        assert!(joined.is_err());
        assert!(connections.take().is_some());
        drop(active);
        assert_eq!(connections.0.load(Ordering::Relaxed), 0);
    }
}
