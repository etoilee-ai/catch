use catch_domain::{DirLevel, GitEntry, Observation, ObservationStatus};
use catch_store::Writer;
use rusqlite::Connection;

#[test]
fn upgrade_lists_confirmed_repositories_to_read_once_for_their_remote() {
    let dir = tempfile::tempdir().unwrap();
    let make = |cwd: &str, git: Option<GitEntry>, remote: Option<&str>| Observation {
        cwd: cwd.into(),
        status: ObservationStatus::Resolved,
        issue: None,
        needs_recheck: false,
        levels: vec![DirLevel {
            dir: cwd.into(),
            git,
            markers: Vec::new(),
            remote: remote.map(str::to_owned),
            remote_unread: None,
        }],
    };
    {
        let mut writer = Writer::open(dir.path()).unwrap();
        writer.put_observation(&make("/work/app", Some(GitEntry::Repository), None), 1).unwrap();
        writer
            .put_observation(
                &make("/work/known", Some(GitEntry::Repository), Some("git@github.com:org/app.git")),
                1,
            )
            .unwrap();
        writer.put_observation(&make("/work/plain", None, None), 1).unwrap();
    }
    {
        let conn = Connection::open(dir.path().join("archive.db")).unwrap();
        conn.execute("DELETE FROM schema_migration WHERE id = '20261201120000_observed_remotes'", [])
            .unwrap();
        conn.execute("DROP TABLE remote_pending", []).unwrap();
    }
    let writer = Writer::open(dir.path()).unwrap();
    assert_eq!(writer.reader().remote_pending().unwrap(), ["/work/app"]);
    let app = writer.reader().observation("/work/app").unwrap().unwrap();
    assert!(!app.needs_recheck, "the confirmed identity is not read again");
    drop(writer);
    dir.close().unwrap();
}

#[test]
fn saving_a_confirmed_repository_without_its_remote_lists_it() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let mut observation = Observation {
        cwd: "/work/app".into(),
        status: ObservationStatus::Resolved,
        issue: None,
        needs_recheck: false,
        levels: vec![DirLevel {
            dir: "/work/app".into(),
            git: Some(GitEntry::Repository),
            markers: Vec::new(),
            remote: None,
            remote_unread: None,
        }],
    };
    writer.put_observation(&observation, 1).unwrap();
    assert_eq!(writer.reader().remote_pending().unwrap(), ["/work/app"]);
    observation.levels[0].remote = Some("git@github.com:org/app.git".into());
    writer.put_observation(&observation, 2).unwrap();
    assert!(writer.reader().remote_pending().unwrap().is_empty());
    // A fresh read found the remote missing: nothing is left to read.
    observation.levels[0].remote = None;
    writer.put_observation_with_move(&observation, 3, None).unwrap();
    assert!(writer.reader().remote_pending().unwrap().is_empty());
    // A fresh read could not read the config: the remote is unknown, not absent.
    observation.levels[0].remote_unread = Some(catch_domain::RemoteUnread::Failed);
    writer.put_observation_with_move(&observation, 4, None).unwrap();
    assert_eq!(writer.reader().remote_pending().unwrap(), ["/work/app"]);
    drop(writer);
    dir.close().unwrap();
}
