use catch_domain::{DirLevel, GitEntry, Observation, ObservationStatus};
use catch_store::Writer;
use rusqlite::Connection;

#[test]
fn upgrade_retries_incomplete_git_observations_and_preserves_reliable_identities() {
    let dir = tempfile::tempdir().unwrap();
    let make = |cwd: &str, git| Observation {
        cwd: cwd.into(),
        status: ObservationStatus::Resolved,
        issue: None,
        needs_recheck: false,
        levels: vec![DirLevel {
            dir: cwd.into(),
            git,
            markers: Vec::new(),
            remote: None,
            remote_unread: None,
        }],
    };
    {
        let mut writer = Writer::open(dir.path()).unwrap();
        writer
            .put_observation(&make("/work/broken", Some(GitEntry::Linked { common_dir: None })), 1)
            .unwrap();
        writer
            .put_observation(
                &make("/work/known", Some(GitEntry::Linked { common_dir: Some("/repo/.git".into()) })),
                1,
            )
            .unwrap();
        writer.put_observation(&make("/work/empty", None), 1).unwrap();
    }
    // Prepare the schema immediately before this migration, after closing every store handle.
    {
        let conn = Connection::open(dir.path().join("archive.db")).unwrap();
        conn.execute(
            "DELETE FROM schema_migration WHERE id = '20261126130000_incomplete_project_observations'",
            [],
        )
        .unwrap();
    }
    {
        let writer = Writer::open(dir.path()).unwrap();
        assert_eq!(
            writer.reader().observation("/work/broken").unwrap().unwrap().status,
            ObservationStatus::Missing
        );
        let empty = writer.reader().observation("/work/empty").unwrap().unwrap();
        assert_eq!(empty.status, ObservationStatus::Resolved);
        assert!(
            empty.needs_recheck,
            "old directory-only observations retain their confirmed identity while being rechecked"
        );
        assert_eq!(
            writer.reader().observation("/work/known").unwrap().unwrap(),
            make("/work/known", Some(GitEntry::Linked { common_dir: Some("/repo/.git".into()) }))
        );
    }
    dir.close().unwrap();
}
