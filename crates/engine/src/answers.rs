//! What a read can answer while the writer syncs. The store exists as soon as the writer opens it,
//! so it is empty while the first sync runs: an empty list is true only once a sync finished
//! (PRD: an empty state appears only after a successful read). Every app that serves reads to the
//! UI applies these rules, so the desktop window and the development server answer alike.

use catch_domain::{SyncFailure, SyncState, Unread};

/// Why a read gives no answer, or why its empty answer would not be true.
#[derive(Debug, Clone, PartialEq)]
pub enum Unanswered {
    /// Nothing was read yet: the first sync has not finished.
    NoDataYet,
    /// Sync failed, so nothing was read to answer with.
    SyncFailed { reason: SyncFailure, retryable: bool },
    /// The last sync could not read some sources, so "none" would not be true.
    SourcesUnread { unread: Unread },
}

/// An app's error for a read, which can say [`Unanswered::NoDataYet`] and carry the others.
pub trait ReadFailure: From<Unanswered> {
    fn is_no_data_yet(&self) -> bool;
}

/// A project or artifacts list read while sync is in `state`, taken before the read: what was
/// found is shown, and none only once a finished sync makes that true.
pub fn list_after_sync<T, E: ReadFailure>(read: Result<Vec<T>, E>, state: SyncState) -> Result<Vec<T>, E> {
    match (read, state) {
        (Err(error), SyncState::Failed { reason, retryable, .. }) if error.is_no_data_yet() => {
            Err(Unanswered::SyncFailed { reason, retryable }.into())
        }
        (Ok(found), state) if found.is_empty() => {
            empty_means(state)?;
            Ok(found)
        }
        (result, _) => result,
    }
}

/// Search results read while sync is in `state`. Finding nothing before the import finishes says
/// nothing yet. After it, finding nothing is shown even when the last sync failed or missed
/// sources: the page says the results may be incomplete.
pub fn search_after_sync<T, E: ReadFailure>(
    read: Result<T, E>,
    state: SyncState,
    is_empty: impl Fn(&T) -> bool,
) -> Result<T, E> {
    match (read, state) {
        (Err(error), SyncState::Failed { reason, retryable, .. }) if error.is_no_data_yet() => {
            Err(Unanswered::SyncFailed { reason, retryable }.into())
        }
        (
            Ok(found),
            SyncState::Starting
            | SyncState::WaitingForWriter
            | SyncState::Importing { .. }
            | SyncState::Reindexing { .. },
        ) if is_empty(&found) => Err(Unanswered::NoDataYet.into()),
        (result, _) => result,
    }
}

fn empty_means(state: SyncState) -> Result<(), Unanswered> {
    match state {
        SyncState::Starting
        | SyncState::WaitingForWriter
        | SyncState::Importing { .. }
        | SyncState::Reindexing { .. } => Err(Unanswered::NoDataYet),
        // Sources that could not be read may hold more, so "none" would not be true.
        SyncState::Failed { reason, retryable, .. } => Err(Unanswered::SyncFailed { reason, retryable }),
        SyncState::SyncedWithErrors { unread, .. } => Err(Unanswered::SourcesUnread { unread }),
        SyncState::Synced { .. } => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use catch_store::StoreError;

    use super::*;

    #[derive(Debug, PartialEq)]
    struct Failure(Unanswered);

    impl From<Unanswered> for Failure {
        fn from(unanswered: Unanswered) -> Self {
            Self(unanswered)
        }
    }

    impl ReadFailure for Failure {
        fn is_no_data_yet(&self) -> bool {
            self.0 == Unanswered::NoDataYet
        }
    }

    fn found() -> Result<Vec<u8>, Failure> {
        Ok(vec![1])
    }

    fn no_data() -> Failure {
        Failure(Unanswered::NoDataYet)
    }

    fn disk_full() -> SyncFailure {
        SyncFailure::from(&StoreError::Io(std::io::Error::other("disk full")))
    }

    fn sync_failed() -> Failure {
        Failure(Unanswered::SyncFailed { reason: disk_full(), retryable: true })
    }

    fn unread() -> Unread {
        Unread {
            path: "projects".into(),
            agent: "claude-code".into(),
            agents: vec!["claude-code".into()],
            problem: catch_domain::ReadProblem::System {
                detail: catch_domain::SystemText::verbatim("Permission denied"),
            },
            count: 1,
            quarantined: false,
            retried: true,
        }
    }

    #[test]
    fn an_empty_list_is_empty_only_after_a_finished_sync() {
        let none = || Ok::<Vec<u8>, Failure>(vec![]);
        let reindexing = SyncState::Reindexing { done: 1, total: 3 };
        for state in [SyncState::Starting, SyncState::WaitingForWriter, reindexing] {
            assert_eq!(list_after_sync(none(), state), Err(no_data()));
        }
        let importing = SyncState::Importing { done: 1, total: 3 };
        assert_eq!(list_after_sync(none(), importing.clone()), Err(no_data()), "older files may hold more");
        assert_eq!(list_after_sync(found(), importing), found(), "what was found shows");
        let failed = SyncState::failed(disk_full(), true);
        for read in [none(), Err(no_data())] {
            assert_eq!(list_after_sync(read, failed.clone()), Err(sync_failed()));
        }
        let partial = SyncState::SyncedWithErrors { at: 1.0, unread: unread() };
        assert_eq!(
            list_after_sync(none(), partial),
            Err(Failure(Unanswered::SourcesUnread { unread: unread() }))
        );
        assert_eq!(list_after_sync(none(), SyncState::Synced { at: 1.0 }), Ok(vec![]));
    }

    #[test]
    fn a_search_finds_nothing_only_after_the_import() {
        let nothing = || Ok::<Vec<u8>, Failure>(vec![]);
        let importing = SyncState::Importing { done: 1, total: 3 };
        let early = search_after_sync(nothing(), importing.clone(), Vec::is_empty);
        assert_eq!(early, Err(no_data()), "older files may hold matches");
        let shown = search_after_sync(found(), importing, Vec::is_empty);
        assert_eq!(shown, found(), "what was found shows while the import runs");
        let failed = SyncState::failed(disk_full(), true);
        assert_eq!(
            search_after_sync(Err(no_data()), failed.clone(), Vec::<u8>::is_empty),
            Err(sync_failed())
        );
        // Once the import is over, what is stored is searched, whatever the last sync missed.
        let partial = SyncState::SyncedWithErrors { at: 1.0, unread: unread() };
        for state in [partial, failed, SyncState::Synced { at: 1.0 }] {
            assert_eq!(search_after_sync(nothing(), state, Vec::is_empty), Ok(vec![]));
        }
    }
}
