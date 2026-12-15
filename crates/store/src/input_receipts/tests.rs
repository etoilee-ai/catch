use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

use catch_domain::{InputDelivery, InputOrigin, InputReceipt};
use rusqlite::trace::{TraceEvent, TraceEventCodes};

use crate::Writer;

fn receipt(id: &str, cwd: &str) -> InputReceipt {
    InputReceipt {
        submission_id: id.into(),
        agent: "test-agent".into(),
        session_id: id.into(),
        cwd: cwd.into(),
        origin: InputOrigin::Automated,
        delivery: InputDelivery::Unconfirmed,
        source_input_id: None,
    }
}

fn count_statements(writer: &mut Writer, fragment: &'static str) -> Arc<AtomicUsize> {
    let count = Arc::new(AtomicUsize::new(0));
    let observed = count.clone();
    writer
        .conn_mut()
        .trace_v2(
            TraceEventCodes::SQLITE_TRACE_STMT,
            Some(move |event: TraceEvent<'_>| {
                if let TraceEvent::Stmt(_, sql) = event
                    && sql.contains(fragment)
                {
                    observed.fetch_add(1, Ordering::Relaxed);
                }
            }),
        )
        .unwrap();
    count
}

#[test]
fn receipt_only_cleanup_reads_candidates_once_for_all_exclusions() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    for (id, cwd) in [("first", "/first/app"), ("second", "/second/app"), ("keep", "/included")] {
        writer.record_input_receipt(&receipt(id, cwd)).unwrap();
    }
    for excluded in ["/first", "/second", "/third"] {
        writer.exclude_dir(excluded, 0).unwrap();
    }
    let reads = count_statements(&mut writer, "FROM input_receipt r");
    writer.purge_unindexed_input_receipts().unwrap();
    assert_eq!(reads.load(Ordering::Relaxed), 1, "candidate reads must not multiply by exclusions");
    for id in ["first", "second"] {
        assert!(writer.reader().input_receipt(id).unwrap().is_none());
    }
    assert!(writer.reader().input_receipt("keep").unwrap().is_some());
    let changes = writer.total_changes();
    writer.purge_unindexed_input_receipts().unwrap();
    assert_eq!(reads.load(Ordering::Relaxed), 2);
    assert_eq!(writer.total_changes(), changes);
    drop(writer);
    dir.close().unwrap();
}

#[test]
fn unchanged_receipt_journals_do_not_read_indexed_provenance() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let reads = count_statements(&mut writer, "idx.input_provenance");
    writer.reconcile_input_receipts().unwrap();
    assert_eq!(reads.load(Ordering::Relaxed), 0);
    writer.record_input_receipt(&receipt("pending", "/work")).unwrap();
    writer.reconcile_input_receipts().unwrap();
    reads.store(0, Ordering::Relaxed);
    writer.reconcile_input_receipts().unwrap();
    assert_eq!(reads.load(Ordering::Relaxed), 0);
    drop(writer);
    dir.close().unwrap();
}
