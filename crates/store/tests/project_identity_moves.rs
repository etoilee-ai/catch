use catch_domain::{DirLevel, GitEntry, Observation, ObservationStatus, ProjectEdit};
use catch_store::Writer;

#[test]
fn confirmed_identity_and_pending_decision_migration_survive_each_restart_boundary() {
    let data = tempfile::tempdir().unwrap();
    let confirmed = Observation {
        cwd: "/worktree/src".into(),
        status: ObservationStatus::Resolved,
        levels: vec![DirLevel {
            dir: "/worktree".into(),
            git: Some(GitEntry::Linked { common_dir: Some("/repository/.git".into()) }),
            markers: Vec::new(),
            remote: None,
            remote_unread: None,
        }],
        issue: None,
        needs_recheck: false,
    };
    let mut writer = Writer::open(data.path()).unwrap();
    writer.edit_project("/worktree", &ProjectEdit { hidden: true, ..Default::default() }).unwrap();
    writer.put_observation_with_move(&confirmed, 1, Some(("/worktree", "/repository"))).unwrap();
    drop(writer);
    let mut writer = Writer::open(data.path()).unwrap();
    assert_eq!(writer.reader().observation(&confirmed.cwd).unwrap(), Some(confirmed));
    assert_eq!(
        writer.reader().project_identity_moves().unwrap(),
        [("/worktree".into(), "/repository".into())]
    );
    writer.move_project_decisions("/worktree", "/repository").unwrap();
    drop(writer);
    let mut writer = Writer::open(data.path()).unwrap();
    assert_eq!(writer.reader().project_identity_moves().unwrap().len(), 1);
    writer.move_project_decisions("/worktree", "/repository").unwrap();
    assert!(writer.reader().project_edit("/repository").unwrap().hidden);
    writer.finish_project_identity_move("/worktree", "/repository").unwrap();
    drop(writer);
    let writer = Writer::open(data.path()).unwrap();
    assert!(writer.reader().project_identity_moves().unwrap().is_empty());
    assert!(writer.reader().project_edit("/repository").unwrap().hidden);
}
