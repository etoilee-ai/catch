use super::*;
use crate::test_support::{add_records, dir, engine};
use catch_domain::{Event, LibraryProjectState, MarkdownGeneration, ParsedRecord, ProjectEdit};

#[test]
fn project_navigation_follows_current_names_activity_and_visibility_without_touching_files() {
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let data = home.join("data");
    let mut engine = engine(&data, &home);
    let mut lib = Library {
        root: dir(&data, "sessions"),
        generation: MarkdownGeneration::Paused,
        ..Default::default()
    };
    let cases = [
        ("new", "z-new", Some(80), "zeta"),
        ("old", "a-old", Some(60), "alpha"),
        ("mixed-active", "mixed", Some(10), "mixed"),
        ("mixed-archive", "mixed", Some(1000), "mixed"),
        ("hidden", "hidden", Some(900), "hidden"),
        ("archived", "archived", Some(800), "archived"),
        ("undated", "undated", None, "undated"),
    ];
    for (id, name, at, folder) in cases {
        let project = dir(&home, name);
        add_records(
            &mut engine.store,
            id,
            &[ParsedRecord {
                session_id: Some(id.into()),
                cwd: Some(project.to_string_lossy().into_owned()),
                at,
                events: vec![Event::Prompt { text: id.into() }],
                ..Default::default()
            }],
        );
        lib.publish(
            &super::super::key("claude-code", id),
            project.to_str().unwrap(),
            Path::new(folder).join(format!("{id}.md")),
            id.as_bytes(),
        )
        .unwrap();
    }
    lib.save(&data).unwrap();
    engine.sync().unwrap();
    for id in ["archived", "mixed-archive"] {
        engine
            .store
            .set_archived(catch_store::FileKey { agent: "claude-code", path: &format!("/{id}.jsonl") }, true)
            .unwrap();
    }
    let hidden = home.join("hidden").to_string_lossy().into_owned();
    engine.store.edit_project(&hidden, &ProjectEdit { hidden: true, ..Default::default() }).unwrap();
    lib.publish("retained", "missing-project", "retained/notes.md".into(), b"my annotation").unwrap();
    lib.save(&data).unwrap();
    let before = fs::read(data.join(super::super::MANIFEST)).unwrap();
    let listing = folders(engine.reader(), &data, None).unwrap();
    assert_eq!(
        listing.folders.iter().map(|folder| folder.path.as_str()).collect::<Vec<_>>(),
        ["zeta", "alpha", "mixed", "undated", "hidden", "archived", "retained"]
    );
    assert_eq!(
        listing
            .projects
            .iter()
            .filter(|p| p.state == LibraryProjectState::Current)
            .map(|p| p.summary.clone())
            .collect::<Vec<_>>(),
        engine.reader().projects().unwrap()
    );
    assert_eq!(
        listing.projects.iter().find(|p| p.summary.id == hidden).unwrap().state,
        LibraryProjectState::Hidden
    );
    let archived =
        listing.projects.iter().filter(|p| p.state == LibraryProjectState::Archived).collect::<Vec<_>>();
    assert_eq!(archived.len(), 1);
    assert_eq!(archived[0].summary.name, "archived");
    let new_id = home.join("z-new").to_string_lossy().into_owned();
    engine
        .store
        .edit_project(&new_id, &ProjectEdit { name: Some("Renamed project".into()), ..Default::default() })
        .unwrap();
    let renamed = folders(engine.reader(), &data, Some(&new_id)).unwrap();
    assert_eq!(renamed.initial.as_deref(), Some("zeta"));
    assert_eq!(renamed.folders.len(), 1);
    assert_eq!(
        renamed.projects.iter().find(|p| p.summary.id == new_id).unwrap().summary.name,
        "Renamed project"
    );
    assert_eq!(fs::read(data.join(super::super::MANIFEST)).unwrap(), before);
    assert_eq!(fs::read_to_string(lib.root.join("retained/notes.md")).unwrap(), "my annotation");
    fs::remove_file(lib.root.join("zeta/new.md")).unwrap();
    assert!(folders(engine.reader(), &data, Some(&new_id)).unwrap().folders.is_empty());
}
