use std::fs::{self, File, FileTimes};
use std::time::{Duration, UNIX_EPOCH};

use catch_domain::{Event, ParsedRecord};

use crate::{artifact, test_support};

#[test]
fn sync_discovers_script_documents_from_record_boundaries_and_keeps_deleted_files() {
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let work = test_support::dir(home.path(), "work");
    fs::create_dir_all(work.join("output")).unwrap();
    let path = work.join("output/report.pdf");
    fs::write(&path, b"document").unwrap();
    File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_times(FileTimes::new().set_modified(UNIX_EPOCH + Duration::from_secs(1_100)))
        .unwrap();
    let mut engine = test_support::engine(data.path(), home.path());
    test_support::add_records(
        &mut engine.store,
        "script",
        &[
            ParsedRecord {
                session_id: Some("script".into()),
                cwd: Some(work.to_string_lossy().into()),
                at: Some(1_000_000),
                events: vec![Event::Prompt { text: "Make a report".into() }],
                ..Default::default()
            },
            ParsedRecord { session_id: Some("script".into()), at: Some(1_100_000), ..Default::default() },
        ],
    );
    engine.sync().unwrap();
    let list = || artifact::artifacts(engine.reader(), &engine.host, None, &[]).unwrap();
    let files = list();
    assert_eq!(files.len(), 1, "a script document must be listed without a write-tool event");
    assert_eq!(std::path::Path::new(&files[0].path), path);
    assert_eq!(files[0].session_id, "script");
    fs::remove_file(&path).unwrap();
    assert!(list()[0].missing);
}

fn write_at(path: &std::path::Path, at: u64) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, b"document").unwrap();
    File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_times(FileTimes::new().set_modified(UNIX_EPOCH + Duration::from_millis(at)))
        .unwrap();
}

fn session(engine: &mut crate::Engine, id: &str, cwd: &std::path::Path, first: i64, last: i64) {
    test_support::add_records(
        &mut engine.store,
        id,
        &[
            ParsedRecord {
                session_id: Some(id.into()),
                cwd: Some(cwd.to_string_lossy().into()),
                at: Some(first),
                events: vec![Event::Prompt { text: id.into() }],
                ..Default::default()
            },
            ParsedRecord { session_id: Some(id.into()), at: Some(last), ..Default::default() },
        ],
    );
}

#[test]
fn windows_types_subdirectories_and_exclusions_are_shared_with_search() {
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let work = test_support::dir(home.path(), "work");
    for (name, at) in [
        ("report.PDF", 1_000_000),
        ("out/letter.docx", 1_100_000),
        ("out/sales.xlsx", 998_000),
        ("out/slides.pptx", 1_102_000),
        ("early.pdf", 997_999),
        ("late.pdf", 1_102_001),
        ("picture.png", 1_000_000),
        ("tests/test.pdf", 1_000_000),
        (".hidden/hidden.docx", 1_000_000),
        ("node_modules/package/doc.pdf", 1_000_000),
        ("vendor/doc.pdf", 1_000_000),
        ("private/doc.pdf", 1_000_000),
        ("a/b/c/d/e/f/g/deep.pdf", 1_000_000),
    ] {
        write_at(&work.join(name), at);
    }
    let mut engine = test_support::engine(data.path(), home.path());
    session(&mut engine, "s", &work, 1_000_000, 1_100_000);
    engine.store.exclude_dir(&work.join("private").to_string_lossy(), 0).unwrap();
    engine.sync().unwrap();
    let files = artifact::artifacts(engine.reader(), &engine.host, None, &[]).unwrap();
    assert_eq!(files.len(), 4, "{files:?}");
    assert!(files.iter().all(|f| f.source == catch_domain::ArtifactSource::SessionWindow
        && f.prompt.is_none()
        && !f.created));
    let search = crate::search::Search::new(vec![]);
    assert_eq!(search.find(engine.reader(), &engine.host, "sales").unwrap().artifacts.len(), 1);
    assert!(!engine.sync().unwrap().changed, "unchanged observations do not invalidate the UI");
    engine.edit(|edit| edit.exclude_dir(&work.join("out"))).unwrap();
    assert_eq!(
        engine.reader().written_files(None).unwrap().len(),
        1,
        "exclude a child output directory without deleting its session"
    );
}

#[test]
fn overlapping_sessions_have_stable_ownership_but_direct_writes_take_precedence() {
    use catch_domain::WriteAction;
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let work = test_support::dir(home.path(), "work");
    let path = work.join("report.pdf");
    write_at(&path, 1_000_000);
    let mut engine = test_support::engine(data.path(), home.path());
    session(&mut engine, "z", &work, 999_000, 1_010_000);
    session(&mut engine, "a", &work, 999_000, 1_010_000);
    engine.sync().unwrap();
    assert_eq!(engine.reader().written_files(None).unwrap()[0].session_id, "a");
    assert!(!engine.sync().unwrap().changed);
    test_support::add_records(
        &mut engine.store,
        "direct",
        &[ParsedRecord {
            session_id: Some("direct".into()),
            cwd: Some(work.to_string_lossy().into()),
            at: Some(1_000_001),
            events: vec![Event::FileWritten {
                path: path.to_string_lossy().into(),
                action: WriteAction::Created,
            }],
            ..Default::default()
        }],
    );
    engine.sync().unwrap();
    let file = &engine.reader().written_files(None).unwrap()[0];
    assert_eq!(file.session_id, "direct");
    assert_eq!(file.source, catch_domain::ArtifactSource::AgentWrite);
}

#[test]
fn ownership_follows_current_record_windows_when_a_session_continues() {
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let work = test_support::dir(home.path(), "work");
    write_at(&work.join("report.pdf"), 1_000_000);
    let mut engine = test_support::engine(data.path(), home.path());
    session(&mut engine, "a", &work, 999_000, 1_000_000);
    session(&mut engine, "b", &work, 999_000, 1_001_000);
    engine.sync().unwrap();
    assert_eq!(engine.reader().written_files(None).unwrap()[0].session_id, "a");
    test_support::add_records(
        &mut engine.store,
        "a",
        &[ParsedRecord { session_id: Some("a".into()), at: Some(1_020_000), ..Default::default() }],
    );
    engine.sync().unwrap();
    assert_eq!(engine.reader().written_files(None).unwrap()[0].session_id, "b");
    assert_eq!(engine.reader().searchable_files().unwrap()[0].session_id, "b");
}

#[cfg(unix)]
#[test]
fn directory_links_and_protected_roots_do_not_bypass_read_policy() {
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    // macOS temporary paths have a symlinked ancestor (/var -> /private/var).
    let home_link = home.path().join("home-link");
    fs::create_dir(home.path().join("real-home")).unwrap();
    std::os::unix::fs::symlink(home.path().join("real-home"), &home_link).unwrap();
    let work = test_support::dir(&home_link, "work");
    let protected = test_support::dir(&home_link, "Documents");
    write_at(&protected.join("private.pdf"), 1_000_000);
    std::os::unix::fs::symlink(&protected, work.join("linked")).unwrap();
    let alias = home_link.join("alias");
    std::os::unix::fs::symlink(&protected, &alias).unwrap();
    let mut engine = test_support::engine(data.path(), &home_link);
    session(&mut engine, "safe", &work, 1_000_000, 1_100_000);
    session(&mut engine, "protected", &protected, 1_000_000, 1_100_000);
    session(&mut engine, "alias", &alias, 1_000_000, 1_100_000);
    engine.sync().unwrap();
    assert!(engine.reader().written_files(None).unwrap().is_empty());
}

#[test]
fn library_and_unmanaged_cloud_roots_are_skipped_but_opted_in_icloud_is_discovered() {
    use catch_domain::ProtectedFolder;
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let cloud = ProtectedFolder::IcloudDrive.path(home.path());
    write_at(&home.path().join("Library/Containers/app/Data/private.pdf"), 1_000_000);
    write_at(&cloud.join("report.pdf"), 1_000_000);
    let provider = home.path().join("Library/CloudStorage/provider/project");
    write_at(&provider.join("report.pdf"), 1_000_000);
    let mut engine = test_support::engine(data.path(), home.path());
    session(&mut engine, "home", home.path(), 1_000_000, 1_100_000);
    // An agent's recorded cwd is not a file-provider access grant to Catch.
    session(&mut engine, "provider", &provider, 1_000_000, 1_100_000);
    engine.sync().unwrap();
    assert!(engine.reader().written_files(None).unwrap().is_empty());
    engine.store.request_folder(&cloud.to_string_lossy(), 0).unwrap();
    engine.sync().unwrap();
    let files = engine.reader().written_files(None).unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(std::path::Path::new(&files[0].path), cloud.join("report.pdf"));
}

#[test]
fn a_later_script_regeneration_replaces_an_older_direct_write() {
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let work = test_support::dir(home.path(), "work");
    let path = work.join("report.pdf");
    write_at(&path, 2_000_000);
    let mut engine = test_support::engine(data.path(), home.path());
    test_support::add_records(
        &mut engine.store,
        "direct",
        &[ParsedRecord {
            session_id: Some("direct".into()),
            cwd: Some(work.to_string_lossy().into()),
            at: Some(1_000_000),
            events: vec![Event::FileWritten {
                path: path.to_string_lossy().into(),
                action: catch_domain::WriteAction::Created,
            }],
            ..Default::default()
        }],
    );
    // A still-running, older writer must not preserve the newer direct writer's stale ownership.
    test_support::add_records(
        &mut engine.store,
        "older",
        &[
            ParsedRecord {
                session_id: Some("older".into()),
                cwd: Some(work.to_string_lossy().into()),
                at: Some(500_000),
                events: vec![Event::FileWritten {
                    path: path.to_string_lossy().into(),
                    action: catch_domain::WriteAction::Modified,
                }],
                ..Default::default()
            },
            ParsedRecord { session_id: Some("older".into()), at: Some(3_000_000), ..Default::default() },
        ],
    );
    session(&mut engine, "script", &work, 1_999_000, 2_001_000);
    engine.sync().unwrap();
    let files = engine.reader().written_files(None).unwrap();
    assert_eq!(files[0].session_id, "script");
    assert_eq!(files[0].at, Some(2_000_000));
    assert_eq!(files[0].source, catch_domain::ArtifactSource::SessionWindow);
    assert!(!files[0].created);
    assert!(files[0].prompt.is_none());
    assert_eq!(engine.reader().searchable_files().unwrap()[0].session_id, "script");
}
