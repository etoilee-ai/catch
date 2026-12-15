use std::path::Path;

use catch_domain::{
    Event, FolderAccess, FolderAccessState, Observation, ObservationStatus, ParsedRecord, ProjectEdit,
    ProtectedFolder, WriteAction,
};

use super::{Folders, folder_access};
use crate::test_support::{add_records, engine};
use crate::{Engine, artifact, overview};

/// A conversation in `cwd` that wrote `wrote`.
fn conversation(engine: &mut Engine, cwd: &Path, wrote: &Path) {
    let record = ParsedRecord {
        session_id: Some("s1".into()),
        at: Some(1),
        cwd: Some(cwd.to_string_lossy().into_owned()),
        events: vec![
            Event::Prompt { text: "write the plan".into() },
            Event::FileWritten { path: wrote.to_string_lossy().into_owned(), action: WriteAction::Created },
        ],
        ..Default::default()
    };
    add_records(&mut engine.store, "s1", &[record]);
}

fn desktop(state: FolderAccessState, project: &Path) -> Vec<FolderAccess> {
    let project_ids = vec![project.to_string_lossy().into_owned()];
    vec![FolderAccess { folder: ProtectedFolder::Desktop, state, project_ids }]
}

#[test]
fn a_protected_folder_is_read_only_once_the_user_asks() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let shop = home.path().join("Desktop").join("shop");
    let src = shop.join("src");
    std::fs::create_dir_all(shop.join(".git")).unwrap();
    std::fs::create_dir_all(&src).unwrap();
    std::fs::write(src.join("README.md"), "# src\n\nWhat src is for.\n").unwrap();
    std::fs::write(src.join("plan.md"), "# The plan\n").unwrap();
    let mut engine = engine(data.path(), home.path());
    conversation(&mut engine, &src, &src.join("plan.md"));
    engine.sync().unwrap();

    // The blocked read records a dependency without touching the protected directory; the
    // conversation stays readable and lists name the file without reading it.
    let src_id = src.to_string_lossy().into_owned();
    assert_eq!(
        engine.reader().observation(&src_id).unwrap().unwrap().status,
        ObservationStatus::PermissionDenied
    );
    assert_eq!(engine.reader().projects().unwrap()[0].id, catch_domain::PENDING_PROJECT_ID);
    assert_eq!(
        folder_access(engine.reader(), &engine.host, &[]).unwrap(),
        desktop(FolderAccessState::NotRequested, Path::new(catch_domain::PENDING_PROJECT_ID))
    );
    let listed = artifact::artifacts(engine.reader(), &engine.host, None, &[]).unwrap();
    assert_eq!((listed[0].title.as_deref(), listed[0].missing), (None, false));
    let purposes = overview::project_purposes(engine.reader(), &engine.host, &[src_id]).unwrap();
    assert_eq!(purposes[0], None, "no project identity has been confirmed for this directory");
    let search = crate::search::Search::new(Vec::new());
    let hits = |engine: &Engine| search.find(engine.reader(), &engine.host, "The plan").unwrap().artifacts;
    assert!(hits(&engine).is_empty(), "a blocked document can only match by filename");

    engine.edit(|edit| edit.request_folder_access(ProtectedFolder::Desktop)).unwrap();
    assert_eq!(
        folder_access(engine.reader(), &engine.host, &[]).unwrap(),
        desktop(FolderAccessState::Allowed, &shop)
    );
    let listed = artifact::artifacts(engine.reader(), &engine.host, None, &[]).unwrap();
    assert_eq!(listed[0].title.as_deref(), Some("The plan"));
    assert_eq!(hits(&engine)[0].name, "The plan");
}

#[test]
fn a_refused_folder_is_not_read_for_lists_and_one_directory_does_not_refuse_it() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let notes = home.path().join("Desktop").join("notes");
    std::fs::create_dir_all(&notes).unwrap();
    std::fs::write(notes.join("plan.md"), "# The plan\n").unwrap();
    let mut engine = engine(data.path(), home.path());
    conversation(&mut engine, &notes, &notes.join("plan.md"));
    engine.sync().unwrap();
    // macOS was asked, and a working directory there was refused for its own permissions.
    engine.edit(|edit| edit.request_folder_access(ProtectedFolder::Desktop)).unwrap();
    let cwd = notes.to_string_lossy().into_owned();
    let refused = Observation {
        issue: None,
        needs_recheck: false,
        cwd,
        status: ObservationStatus::PermissionDenied,
        levels: Vec::new(),
    };
    engine.store.put_observation(&refused, 1).unwrap();

    // The folder itself opens: the refusal was the directory's own, so the folder is allowed.
    let allowed = desktop(FolderAccessState::Allowed, &notes);
    assert_eq!(folder_access(engine.reader(), &engine.host, &[]).unwrap(), allowed);

    let folders = Folders::read_with(engine.reader(), &engine.host, |_| true).unwrap();
    assert!(!folders.readable(&notes.join("plan.md")));
    let listed = artifact::artifacts_in(engine.reader(), &engine.host, &folders, None, &[]).unwrap();
    assert_eq!((listed[0].title.as_deref(), listed[0].missing), (None, false));
}

#[test]
fn a_file_an_agent_wrote_to_a_protected_folder_can_be_let_in_without_a_project_there() {
    // Outside its project a file is classified by its whole path, where a hidden temporary
    // directory would make it configuration rather than an artifact.
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::Builder::new().prefix("home").tempdir().unwrap();
    let app = home.path().join("code").join("app");
    let report = home.path().join("Desktop").join("report.md");
    std::fs::create_dir_all(&app).unwrap();
    std::fs::create_dir_all(report.parent().unwrap()).unwrap();
    std::fs::write(&report, "# Report\n").unwrap();
    let mut engine = engine(data.path(), home.path());
    conversation(&mut engine, &app, &report);
    engine.sync().unwrap();

    let desktop_only =
        |state| FolderAccess { folder: ProtectedFolder::Desktop, state, project_ids: Vec::new() };
    let asked = folder_access(engine.reader(), &engine.host, &[]).unwrap();
    assert_eq!(asked, [desktop_only(FolderAccessState::NotRequested)]);
    assert_eq!(artifact::artifacts(engine.reader(), &engine.host, None, &[]).unwrap()[0].title, None);

    engine.edit(|edit| edit.request_folder_access(ProtectedFolder::Desktop)).unwrap();
    let let_in = folder_access(engine.reader(), &engine.host, &[]).unwrap();
    assert_eq!(let_in, [desktop_only(FolderAccessState::Allowed)]);
    let listed = artifact::artifacts(engine.reader(), &engine.host, None, &[]).unwrap();
    assert_eq!(listed[0].title.as_deref(), Some("Report"));
}

#[test]
fn what_the_user_set_before_letting_catch_in_stays_with_the_project() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let shop = home.path().join("Desktop").join("shop");
    let src = shop.join("src");
    std::fs::create_dir_all(shop.join(".git")).unwrap();
    std::fs::create_dir_all(&src).unwrap();
    let mut engine = engine(data.path(), home.path());
    conversation(&mut engine, &src, &src.join("plan.md"));
    engine.sync().unwrap();
    let named = ProjectEdit { name: Some("Shop".into()), ..Default::default() };
    engine.edit(|edit| edit.edit_project(&src.to_string_lossy(), &named)).unwrap();

    engine.edit(|edit| edit.request_folder_access(ProtectedFolder::Desktop)).unwrap();
    let projects = engine.reader().projects().unwrap();
    let names: Vec<_> = projects.iter().map(|p| (p.id.clone(), p.name.clone())).collect();
    assert_eq!(names, [(shop.to_string_lossy().into_owned(), "Shop".to_owned())]);
}

#[test]
fn a_merge_made_while_macos_refused_holds_once_it_allows() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let shop = home.path().join("Desktop").join("shop");
    let src = shop.join("src");
    let other = home.path().join("code").join("other");
    std::fs::create_dir_all(shop.join(".git")).unwrap();
    std::fs::create_dir_all(&src).unwrap();
    std::fs::create_dir_all(other.join(".git")).unwrap();
    let mut engine = engine(data.path(), home.path());
    conversation(&mut engine, &src, &src.join("plan.md"));
    let elsewhere = ParsedRecord {
        session_id: Some("s2".into()),
        at: Some(2),
        cwd: Some(other.to_string_lossy().into_owned()),
        events: vec![Event::Prompt { text: "tidy up".into() }],
        ..Default::default()
    };
    add_records(&mut engine.store, "s2", &[elsewhere]);
    engine.edit(|edit| edit.request_folder_access(ProtectedFolder::Desktop)).unwrap();
    // macOS refused the working directory, so it was its own project when the user merged it.
    let cwd = src.to_string_lossy().into_owned();
    let refused = Observation {
        issue: None,
        needs_recheck: false,
        cwd: cwd.clone(),
        status: ObservationStatus::PermissionDenied,
        levels: Vec::new(),
    };
    engine.store.put_observation(&refused, 1).unwrap();
    let other_id = other.to_string_lossy().into_owned();
    // Allowed now: grouping again finds the repository, and the merge goes with the conversation.
    engine.edit(|edit| edit.merge_project(&cwd, &other_id)).unwrap();
    engine.sync().unwrap();
    let projects = engine.reader().projects().unwrap();
    let ids: Vec<_> = projects.iter().map(|p| (p.id.clone(), p.session_count)).collect();
    assert_eq!(ids, [(other_id, 2)]);
}

#[test]
fn a_project_merged_into_one_macos_refused_follows_it_in_the_same_sync() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let shop = home.path().join("Desktop").join("shop");
    let src = shop.join("src");
    let other = home.path().join("code").join("other");
    std::fs::create_dir_all(shop.join(".git")).unwrap();
    std::fs::create_dir_all(&src).unwrap();
    std::fs::create_dir_all(other.join(".git")).unwrap();
    let mut engine = engine(data.path(), home.path());
    conversation(&mut engine, &src, &src.join("plan.md"));
    let elsewhere = ParsedRecord {
        session_id: Some("s2".into()),
        at: Some(2),
        cwd: Some(other.to_string_lossy().into_owned()),
        events: vec![Event::Prompt { text: "tidy up".into() }],
        ..Default::default()
    };
    add_records(&mut engine.store, "s2", &[elsewhere]);
    engine.sync().unwrap();
    let cwd = src.to_string_lossy().into_owned();
    engine.edit(|edit| edit.merge_project(&other.to_string_lossy(), &cwd)).unwrap();
    // The user then let Catch in and macOS refused the directory, as a sync would record it.
    let desktop = home.path().join("Desktop");
    engine.store.request_folder(&desktop.to_string_lossy(), 1).unwrap();
    let refused = Observation {
        issue: None,
        needs_recheck: false,
        cwd,
        status: ObservationStatus::PermissionDenied,
        levels: Vec::new(),
    };
    engine.store.put_observation(&refused, 1).unwrap();

    // One sync finds the repository and takes the merged project's conversations along.
    engine.sync().unwrap();
    let projects = engine.reader().projects().unwrap();
    let ids: Vec<_> = projects.iter().map(|p| (p.id.clone(), p.session_count)).collect();
    assert_eq!(ids, [(shop.to_string_lossy().into_owned(), 2)]);
}

#[test]
fn a_directory_observed_elsewhere_does_not_mean_macos_asked_catch() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let notes = home.path().join("Desktop").join("notes");
    std::fs::create_dir_all(&notes).unwrap();
    let mut engine = engine(data.path(), home.path());
    conversation(&mut engine, &notes, &notes.join("plan.md"));
    engine.sync().unwrap();
    // As the command line, answered for the terminal, or an older Catch would have recorded
    // them: a working directory there, and one that was the folder itself.
    for dir in [&notes, &home.path().join("Desktop")] {
        let cwd = dir.to_string_lossy().into_owned();
        let seen = Observation {
            issue: None,
            needs_recheck: false,
            cwd,
            status: ObservationStatus::Resolved,
            levels: Vec::new(),
        };
        engine.store.put_observation(&seen, 1).unwrap();
    }

    let opened = std::cell::Cell::new(false);
    let folders = Folders::read_with(engine.reader(), &engine.host, |_| {
        opened.set(true);
        false
    })
    .unwrap();
    assert!(!opened.get(), "opening the folder would make macOS ask");
    assert!(!folders.readable(&notes));
}
