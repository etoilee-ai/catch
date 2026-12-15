use super::*;
use catch_domain::{StoreFailure, SyncFailure};
use catch_store::{StoreError, Writer};

fn request(data: &Path) -> Reads {
    let host = crate::test_support::host(data);
    let (writer, _) = BackgroundWriter::new(data.into(), host.clone(), Arc::new([]));
    Arc::new(ReadContext::new(
        Arc::new(writer),
        host,
        Arc::new(Search::new(Vec::new())),
        Arc::new([]),
        Arc::default(),
    ))
    .request()
}

#[test]
fn a_library_profile_can_report_its_location_before_its_database_opens() {
    let data = tempfile::tempdir().unwrap();
    let reads = request(data.path());
    assert_eq!(reads.markdown_library().unwrap(), None);
    crate::markdown_library::ensure_default(data.path()).unwrap();
    let root = data.path().canonicalize().unwrap().join("Catch Sessions");
    assert_eq!(reads.markdown_library().unwrap().as_deref(), root.to_str());
    assert_eq!(reads.markdown_generation().unwrap(), catch_domain::MarkdownGeneration::Preparing);
    assert!(matches!(reads.library_folders(None), Err(ReadError::NoDataYet)));
}

#[test]
fn missing_data_and_empty_data_retain_their_sync_meaning() {
    let data = tempfile::tempdir().unwrap();
    let mut reads = request(data.path());
    assert!(!reads.first_run_done().unwrap());
    assert!(matches!(reads.list_projects(), Err(ReadError::NoDataYet)));
    let store = Writer::open(data.path()).unwrap();
    // The request captured Starting before the store was opened: scheduling work cannot make
    // its empty answer authoritative, even though a readable store now exists.
    assert!(matches!(reads.list_projects(), Err(ReadError::NoDataYet)));
    assert!(matches!(reads.search("missing"), Err(ReadError::NoDataYet)));
    assert!(matches!(reads.search_conversations("missing"), Err(ReadError::NoDataYet)));
    assert!(matches!(reads.search_artifacts("missing"), Err(ReadError::NoDataYet)));
    let reason = SyncFailure::from(&StoreError::Io(std::io::Error::other("disk full")));
    reads.state = SyncState::failed(reason, true);
    assert!(matches!(reads.list_projects(), Err(ReadError::SyncFailed { retryable: true, .. })));
    assert!(reads.search("missing").unwrap().is_empty());
    reads.state = SyncState::Synced { at: 1.0 };
    assert!(reads.list_projects().unwrap().is_empty());
    assert!(reads.search_conversations("missing").unwrap().is_empty());
    assert!(reads.search_artifacts("missing").unwrap().is_empty());
    drop(store);
}

#[test]
fn an_unpresentable_empty_artifact_list_still_records_authorization() {
    let data = tempfile::tempdir().unwrap();
    let store = Writer::open(data.path()).unwrap();
    let reads = request(data.path());
    let mut recorded = false;
    let result = reads.list_artifacts(None, |artifacts| {
        assert!(artifacts.is_empty());
        recorded = true;
    });
    assert!(recorded, "the desktop must record the listing before empty-result handling");
    assert!(matches!(result, Err(ReadError::NoDataYet)));
    drop(store);
}

#[test]
fn shared_errors_keep_wire_codes_facts_and_retryability() {
    let path = std::path::PathBuf::from("data");
    for error in [
        StoreError::NewerSchema { path: path.clone(), migration: "future".into() },
        StoreError::MigrationChanged { path: path.clone(), migration: "changed".into() },
        StoreError::Damaged { path },
        StoreError::RestartRequired,
        StoreError::Corrupt("invalid value".into()),
    ] {
        let wire = serde_json::to_value(ReadError::from(EngineError::Store(error))).unwrap();
        assert_eq!(wire["kind"], "store");
        assert_eq!(wire["retryable"], false);
    }
    let error = ReadError::from(StoreError::Locked("data".into()));
    assert!(matches!(error, ReadError::Store { reason: StoreFailure::Locked { .. }, retryable: true }));
    let source = EngineError::SourceDirectory(catch_domain::SourceDirectoryIssue::UnsupportedAgent);
    assert_eq!(serde_json::to_value(ReadError::from(source)).unwrap()["kind"], "source_directory");
}

#[test]
fn write_admission_and_history_preserve_their_wire_reasons() {
    let refused = ReadError::from(crate::writer::WriteError::Refused(catch_domain::WriteRefusal::WriterBusy));
    assert_eq!(
        serde_json::to_value(refused).unwrap(),
        serde_json::json!({
            "kind": "write_refused", "reason": { "code": "writer_busy" }
        })
    );
    let history = ReadError::from(crate::history::HistoryError::Unavailable(
        catch_domain::HistoryIssue::ConversationRemoved,
    ));
    assert_eq!(
        serde_json::to_value(history).unwrap(),
        serde_json::json!({
            "kind": "history", "reason": { "code": "conversation_removed" }
        })
    );
    let damaged = crate::history::HistoryError::Store(StoreError::Damaged { path: "data".into() });
    assert!(matches!(ReadError::from(damaged), ReadError::Store { retryable: false, .. }));
}
