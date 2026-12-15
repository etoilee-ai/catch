//! A retry the user asks for shows as starting before the request returns, and stays so until the
//! attempt it asked for runs.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use catch_domain::{Changes, SyncFailure, SyncState};
use catch_source::SourceAdapter;
use catch_store::StoreError;

use super::run::Loop;
use super::wakes::Wake;
use super::{BackgroundWriter, Shell};
use crate::SyncReport;

/// An app that hears nothing it needs to answer.
struct Quiet;

impl Shell for Quiet {
    fn configure(&self, _: &BTreeMap<String, String>) -> Arc<[SourceAdapter]> {
        Vec::new().into()
    }

    fn changed(&self, _: Changes) {}

    fn synced(&self, _: &SyncReport) {}
}

#[test]
fn a_retry_shows_starting_before_it_returns_and_until_its_attempt_runs() {
    let host = crate::test_support::host(std::path::Path::new(""));
    let (writer, wakes) = BackgroundWriter::new(PathBuf::new(), host, Vec::new().into());
    let shell = Quiet;
    let running = Loop { writer: &writer, shell: &shell, wakes: &wakes };
    let failing =
        SyncState::failed(SyncFailure::from(&StoreError::Io(std::io::Error::other("disk full"))), true);

    // Nothing to retry: the request changes nothing.
    running.set(SyncState::Synced { at: 1.0 });
    writer.request_retry();
    assert_eq!(writer.state(), SyncState::Synced { at: 1.0 });
    assert_eq!(wakes.next(&writer.state(), Duration::ZERO), None);

    // Asked for after the attempt that failed published its result, before the thread looks again.
    running.set(failing.clone());
    writer.request_retry();
    assert_eq!(writer.state(), SyncState::Starting);
    assert_eq!(wakes.next(&writer.state(), Duration::ZERO), Some(Wake::Retry));
    // The same failure again is that retry's answer.
    running.set(failing.clone());
    assert_eq!(writer.state(), failing);

    // Asked for while an attempt the agents' files started ran: a failure it answers stays starting
    // until the retry runs.
    writer.request_retry();
    running.set(failing.clone());
    assert_eq!(writer.state(), SyncState::Starting);
    assert_eq!(wakes.next(&writer.state(), Duration::ZERO), Some(Wake::Retry));
    running.set(failing.clone());

    // An attempt that recovered answers it: the retry has nothing left to do.
    writer.request_retry();
    running.set(SyncState::Synced { at: 2.0 });
    assert_eq!(writer.state(), SyncState::Synced { at: 2.0 });
    assert_eq!(wakes.next(&writer.state(), Duration::ZERO), None);
}
