use catch_domain::{
    Cursor, Event, FileRole, Fingerprint, InputDelivery, InputOrigin, InputReceipt, OriginEvidence,
    ParsedRecord,
};
use catch_store::{FileKey, Writer};

fn receipt() -> InputReceipt {
    InputReceipt {
        submission_id: "host-1".into(),
        agent: "test-agent".into(),
        session_id: "s1".into(),
        cwd: "/work/app".into(),
        origin: InputOrigin::Automated,
        delivery: InputDelivery::Unconfirmed,
        source_input_id: None,
    }
}

fn seed(writer: &mut Writer, session: &str) -> i64 {
    let mut record = ParsedRecord {
        session_id: Some(session.into()),
        cwd: Some("/work/app".into()),
        events: vec![Event::Prompt { text: "Identical ordinary words".into() }],
        ..Default::default()
    };
    record.input.origin = InputOrigin::Interactive;
    record.input.evidence = OriginEvidence::SourceMetadata;
    record.input.source_input_id = Some("native-1".into());
    let cursor = Cursor {
        offset: 1,
        size: 1,
        modified: 0,
        compressed: false,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
    };
    writer
        .append(
            FileKey { agent: "test-agent", path: &format!("/{session}.jsonl") },
            FileRole::Main,
            &cursor,
            &[serde_json::to_string(&record).expect("serialize test record")],
            1,
        )
        .expect("append");
    let work = writer.reader().pending_index_work().expect("work").remove(0);
    let id = work.file_id;
    writer.apply_index(&work, &[(0, record)], 1).expect("index");
    id
}

fn replay(writer: &mut Writer) {
    writer.reconcile_input_receipts().expect("reconcile receipts");
    for work in writer.reader().pending_index_work().expect("pending") {
        let mut facts = catch_store::IndexFacts::new(&work);
        for (seq, raw) in writer.reader().records(work.file_id, work.version, 0).expect("archive") {
            facts.learn(seq, &serde_json::from_str::<ParsedRecord>(&raw).expect("parse"));
        }
        writer
            .index_archive(&work, &facts, |raw| {
                Ok::<_, catch_store::StoreError>(
                    serde_json::from_str(raw).expect("parse retained test record"),
                )
            })
            .expect("replay");
    }
}

#[test]
fn a_late_exact_binding_replays_only_its_conversation_and_survives_an_index_rebuild() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let target = seed(&mut writer, "s1");
    let other = seed(&mut writer, "s2");
    let mut r = receipt();
    assert!(writer.record_input_receipt(&r).unwrap());
    replay(&mut writer);
    assert_eq!(writer.reader().user_prompts().unwrap().len(), 2);
    let progress = |writer: &Writer, session: &str| {
        writer
            .reader()
            .markdown_sessions()
            .unwrap()
            .into_iter()
            .find(|s| s.session_id == session)
            .unwrap()
            .progress
    };
    let old_target = progress(&writer, "s1");
    let old_other = progress(&writer, "s2");
    r.delivery = InputDelivery::Inserted;
    r.source_input_id = Some("native-1".into());
    assert!(writer.record_input_receipt(&r).unwrap());
    // Close after the authority commit and before touching the index.
    drop(writer);
    let mut writer = Writer::open(dir.path()).unwrap();
    replay(&mut writer);
    assert_eq!(writer.reader().user_prompts().unwrap().len(), 1);
    assert_ne!(progress(&writer, "s1"), old_target, "a receipt replay invalidates the exported conversation");
    assert_eq!(progress(&writer, "s2"), old_other);
    assert_eq!(
        writer.reader().input_provenance(target, 0).unwrap().unwrap().evidence,
        OriginEvidence::CatchReceipt
    );
    assert_eq!(writer.reader().input_provenance(other, 0).unwrap().unwrap().origin, InputOrigin::Interactive);
    assert_eq!(writer.reader().input_receipt("host-1").unwrap(), Some(r.clone()));
    assert!(!writer.record_input_receipt(&r).unwrap());
    drop(writer);
    std::fs::remove_file(dir.path().join("index.db")).unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    replay(&mut writer);
    assert_eq!(writer.reader().user_prompts().unwrap().len(), 1);
    assert_eq!(writer.reader().input_receipt("host-1").unwrap(), Some(r));
    writer.purge_under("/work").unwrap();
    assert_eq!(writer.reader().input_receipt("host-1").unwrap(), None);
    drop(writer);
    dir.close().unwrap();
}

#[test]
fn unknown_delivery_never_binds_and_exclusion_also_removes_receipts_before_first_import() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let r = receipt();
    writer.record_input_receipt(&r).unwrap();
    drop(writer);
    let mut writer = Writer::open(dir.path()).unwrap();
    assert_eq!(
        writer.reader().input_receipt("host-1").unwrap().unwrap().delivery,
        InputDelivery::Unconfirmed
    );
    writer.purge_under("/work").unwrap();
    assert_eq!(writer.reader().input_receipt("host-1").unwrap(), None);
    writer.exclude_dir("/work", 0).unwrap();
    assert!(!writer.record_input_receipt(&r).unwrap());
    drop(writer);
    dir.close().unwrap();
}

#[test]
fn receipt_identity_is_immutable_and_native_ids_cannot_bind_two_submissions() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let mut r = receipt();
    writer.record_input_receipt(&r).unwrap();
    let mut changed = r.clone();
    changed.origin = InputOrigin::Interactive;
    assert!(matches!(
        writer.record_input_receipt(&changed),
        Err(catch_store::StoreError::InvalidInputReceipt)
    ));
    r.delivery = InputDelivery::Inserted;
    r.source_input_id = Some("native-1".into());
    writer.record_input_receipt(&r).unwrap();
    let mut conflict = r.clone();
    conflict.submission_id = "host-2".into();
    assert!(matches!(
        writer.record_input_receipt(&conflict),
        Err(catch_store::StoreError::InvalidInputReceipt)
    ));
    conflict.session_id = "another-session".into();
    assert!(writer.record_input_receipt(&conflict).unwrap());
    let mut late = r.clone();
    late.delivery = InputDelivery::Unconfirmed;
    late.source_input_id = None;
    assert!(!writer.record_input_receipt(&late).unwrap());
    assert_eq!(writer.reader().input_receipt("host-1").unwrap(), Some(r));
    drop(writer);
    dir.close().unwrap();
}

#[test]
fn excluding_the_sessions_indexed_directory_removes_receipts_with_an_older_cwd() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    seed(&mut writer, "s1");
    let mut r = receipt();
    r.cwd = "/another/previous-directory".into();
    writer.record_input_receipt(&r).unwrap();
    writer.purge_under("/work").unwrap();
    assert!(writer.reader().input_receipt("host-1").unwrap().is_none());
    assert!(!writer.record_input_receipt(&r).unwrap());
    drop(writer);
    dir.close().unwrap();
}

#[test]
fn excluding_an_older_receipt_directory_preserves_the_included_sessions_binding() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    seed(&mut writer, "s1");
    let mut r = receipt();
    r.cwd = "/another/previous-directory".into();
    r.delivery = InputDelivery::Inserted;
    r.source_input_id = Some("native-1".into());
    writer.record_input_receipt(&r).unwrap();
    replay(&mut writer);
    assert!(writer.reader().user_prompts().unwrap().is_empty());
    writer.exclude_dir("/another", 0).unwrap();
    assert_eq!(writer.purge_under("/another").unwrap(), 0);
    assert_eq!(writer.reader().input_receipt("host-1").unwrap(), Some(r.clone()));
    drop(writer);
    std::fs::remove_file(dir.path().join("index.db")).unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    // Recovery sync purges exclusions before it restores session directories from the archive.
    assert_eq!(writer.purge_under("/another").unwrap(), 0);
    assert_eq!(writer.reader().input_receipt("host-1").unwrap(), Some(r.clone()));
    replay(&mut writer);
    assert_eq!(writer.reader().input_receipt("host-1").unwrap(), Some(r));
    assert!(writer.reader().user_prompts().unwrap().is_empty());
    drop(writer);
    dir.close().unwrap();
}

#[test]
fn reconciled_receipts_and_an_empty_journal_leave_index_progress_unchanged() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    seed(&mut writer, "s1");
    let unchanged = writer.total_changes();
    writer.reconcile_input_receipts().unwrap();
    assert_eq!(writer.total_changes(), unchanged);
    assert!(writer.reader().pending_index_work().unwrap().is_empty());
    let mut r = receipt();
    r.delivery = InputDelivery::Inserted;
    r.source_input_id = Some("native-1".into());
    writer.record_input_receipt(&r).unwrap();
    replay(&mut writer);
    let unchanged = writer.total_changes();
    writer.reconcile_input_receipts().unwrap();
    assert_eq!(writer.total_changes(), unchanged);
    assert!(writer.reader().pending_index_work().unwrap().is_empty());
    // Purge cannot reuse a catch-up revision or hold a later receipt behind its watermark.
    writer.purge_under("/work").unwrap();
    writer.reconcile_input_receipts().unwrap();
    r.submission_id = "host-2".into();
    r.session_id = "s2".into();
    seed(&mut writer, "s2");
    assert_eq!(writer.reader().user_prompts().unwrap().len(), 1);
    writer.record_input_receipt(&r).unwrap();
    replay(&mut writer);
    assert!(writer.reader().user_prompts().unwrap().is_empty());
    drop(writer);
    dir.close().unwrap();
}

#[test]
fn replay_purges_an_excluded_session_even_when_its_receipt_directory_is_included() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    seed(&mut writer, "s1");
    let mut r = receipt();
    r.cwd = "/another/previous-directory".into();
    writer.record_input_receipt(&r).unwrap();
    writer.exclude_dir("/work", 0).unwrap();
    drop(writer);
    std::fs::remove_file(dir.path().join("index.db")).unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    writer.purge_under("/work").unwrap();
    assert!(writer.reader().input_receipt("host-1").unwrap().is_some());
    replay(&mut writer);
    writer.purge_unindexed_input_receipts().unwrap();
    assert!(writer.reader().input_receipt("host-1").unwrap().is_none());
    assert!(writer.reader().session("test-agent", "s1").unwrap().is_none());
    assert!(writer.reader().user_prompts().unwrap().is_empty());
    assert!(writer.reader().pending_index_work().unwrap().is_empty());
    drop(writer);
    dir.close().unwrap();
}
