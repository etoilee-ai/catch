use catch_store::Writer;

#[test]
fn observing_a_new_subdirectory_without_decisions_does_not_request_a_full_regroup() {
    let data = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(data.path()).unwrap();
    let before = writer.total_changes();
    writer.move_project_decisions("/repo/new-directory", "/repo").unwrap();
    assert!(!writer.reader().regroup_pending().unwrap(), "only moved decisions need full-history regrouping");
    assert_eq!(writer.total_changes(), before, "an unseen directory has no decisions to write");
}
