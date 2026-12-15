use super::*;
use crate::markdown_library::Library;

fn folders(data: &Path, project: Option<&str>) -> Result<(Vec<String>, Option<String>)> {
    let reader = catch_store::Reader::open(data)?;
    let result = super::folders(&reader, data, project)?;
    Ok((result.folders.into_iter().map(|folder| folder.path).collect(), result.initial))
}

#[test]
fn documents_follow_live_session_order_instead_of_names_or_file_edits() {
    use crate::test_support::{add_records, dir, engine};
    use catch_domain::{Event, MarkdownGeneration, ParsedRecord};
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let data = home.join("data");
    let project = dir(&home, "project");
    let mut engine = engine(&data, &home);
    let mut lib = Library {
        root: dir(&data, "sessions"),
        generation: MarkdownGeneration::Paused,
        ..Default::default()
    };
    let files = [
        ("latest", Some(30), "z.md"),
        ("tie-a", Some(20), "y.md"),
        ("tie-b", Some(20), "x.md"),
        ("old", Some(10), "a.md"),
        ("undated", None, "b.md"),
    ];
    for (id, at, name) in files {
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
            Path::new("project").join(name),
            id.as_bytes(),
        )
        .unwrap();
    }
    lib.save(&data).unwrap();
    engine.sync().unwrap();
    lib.publish("orphan", project.to_str().unwrap(), "project/00-orphan.md".into(), b"kept document")
        .unwrap();
    lib.save(&data).unwrap();
    let expected = |engine: &crate::Engine| {
        let mut names = engine
            .reader()
            .sessions(Some(project.to_str().unwrap()), None, true, 100)
            .unwrap()
            .sessions
            .into_iter()
            .map(|session| files.iter().find(|(id, _, _)| *id == session.session_id).unwrap().2.to_owned())
            .collect::<Vec<_>>();
        names.push("00-orphan.md".into());
        names
    };
    assert_eq!(documents(&data, "project").unwrap(), expected(&engine));
    assert_eq!(
        documents(&data, "project").unwrap(),
        ["z.md", "y.md", "x.md", "a.md", "b.md", "00-orphan.md"]
    );
    engine
        .store
        .set_archived(catch_store::FileKey { agent: "claude-code", path: "/latest.jsonl" }, true)
        .unwrap();
    fs::write(lib.root.join("project/a.md"), "my annotation").unwrap();
    assert_eq!(documents(&data, "project").unwrap(), expected(&engine));
    // Archived and undated sessions, old files edited today, and orphan documents do not
    // enter the daily list. The threshold is inclusive and uses indexed activity.
    assert_eq!(
        today(engine.reader(), &data, 20).unwrap(),
        [("project".to_owned(), vec!["y.md".to_owned(), "x.md".to_owned()])]
    );
    let manifest = fs::read(data.join(super::super::MANIFEST)).unwrap();
    add_records(
        &mut engine.store,
        "continuation",
        &[ParsedRecord {
            session_id: Some("old".into()),
            cwd: Some(project.to_string_lossy().into_owned()),
            at: Some(40),
            events: vec![Event::Reply { text: "continued conversation".into() }],
            ..Default::default()
        }],
    );
    assert_eq!(documents(&data, "project").unwrap()[0], "a.md");
    // A conversation created before the day belongs when it continues during that day.
    assert_eq!(today(engine.reader(), &data, 35).unwrap(), [("project".to_owned(), vec!["a.md".to_owned()])]);
    assert_eq!(fs::read(data.join(super::super::MANIFEST)).unwrap(), manifest);
    assert_eq!(fs::read_to_string(lib.root.join("project/a.md")).unwrap(), "my annotation");
    fs::remove_file(lib.root.join("project/a.md")).unwrap();
    assert!(today(engine.reader(), &data, 35).unwrap().is_empty());
}

fn library(data: &Path) -> Library {
    drop(catch_store::Writer::open(data).unwrap());
    let root = data.join("sessions");
    fs::create_dir(&root).unwrap();
    Library { root, ..Default::default() }
}

fn documents(data: &Path, folder: &str) -> Result<Vec<String>> {
    let reader = catch_store::Reader::open(data)?;
    super::documents(&reader, data, folder)
}

#[test]
fn browsing_lists_only_folders_with_registered_conversation_markdown() {
    let temp = tempfile::tempdir().unwrap();
    let data = fs::canonicalize(temp.path()).unwrap();
    let mut lib = library(&data);
    lib.publish("z", "project-z", "zeta/z.md".into(), b"conversation").unwrap();
    lib.publish("a", "project-a", "alpha/a.md".into(), b"conversation").unwrap();
    lib.publish("b", "project-a", "alpha/b.md".into(), b"conversation").unwrap();
    lib.save(&data).unwrap();
    fs::create_dir(lib.root.join("notes")).unwrap();
    fs::create_dir(lib.root.join("empty")).unwrap();
    fs::write(lib.root.join("notes/manual.md"), "my note").unwrap();
    fs::write(lib.root.join("stray.md"), "my note").unwrap();

    assert_eq!(folders(&data, None).unwrap(), (vec!["alpha".into(), "zeta".into()], None));
    assert_eq!(folders(&data, Some("project-z")).unwrap(), (vec!["zeta".into()], Some("zeta".into())));
    assert_eq!(folders(&data, Some("unknown")).unwrap(), (vec![], None));
    assert!(documents(&data, "notes").unwrap().is_empty());
}

#[test]
fn body_rereads_external_edits_and_rechecks_an_equal_length_manifest() {
    let temp = tempfile::tempdir().unwrap();
    let data = fs::canonicalize(temp.path()).unwrap();
    let mut lib = library(&data);
    lib.publish("a", "one", "one/a.md".into(), b"first").unwrap();
    lib.save(&data).unwrap();
    let saved = data.join(super::super::MANIFEST);
    let time = fs::metadata(&saved).unwrap().modified().unwrap();
    assert_eq!(body(&data, "one/a.md").unwrap(), "first");
    fs::write(lib.root.join("one/a.md"), "notes").unwrap();
    assert_eq!(body(&data, "one/a.md").unwrap(), "notes");
    lib.entries.get_mut("a").unwrap().relative = "one/b.md".into();
    lib.save(&data).unwrap();
    fs::File::options().write(true).open(saved).unwrap().set_modified(time).unwrap();
    assert!(body(&data, "one/a.md").is_err());
}

#[test]
fn browsing_and_opening_reject_unregistered_files_but_keep_registered_hand_edits() {
    let temp = tempfile::tempdir().unwrap();
    let data = fs::canonicalize(temp.path()).unwrap();
    let mut lib = library(&data);
    lib.publish("b", "project", "project/b.md".into(), b"conversation").unwrap();
    lib.publish("a", "project", "project/a.md".into(), b"conversation").unwrap();
    lib.save(&data).unwrap();
    fs::write(lib.root.join("project/a.md"), "handwritten annotation").unwrap();
    fs::write(lib.root.join("project/artifact.md"), "<!-- catch:conversation:2 -->\nartifact").unwrap();
    fs::write(lib.root.join("project/other.txt"), "private").unwrap();

    assert_eq!(documents(&data, "project").unwrap(), ["a.md", "b.md"]);
    assert_eq!(body(&data, "project/a.md").unwrap(), "handwritten annotation");
    assert!(body(&data, "project/artifact.md").is_err());
    assert!(launch_document(&data, "project/artifact.md", false).is_err());
    assert!(launch_document(&data, "project/artifact.md", true).is_err());
    assert!(documents(&data, "..").is_err());
    assert!(body(&data, "../outside.md").is_err());
    assert!(body(&data, "project/other.txt").is_err());

    lib.entries.remove("a");
    lib.save(&data).unwrap();
    assert_eq!(documents(&data, "project").unwrap(), ["b.md"]);
    assert!(body(&data, "project/a.md").is_err());
    assert_eq!(fs::read_to_string(lib.root.join("project/a.md")).unwrap(), "handwritten annotation");
}

#[test]
fn missing_registered_files_and_their_empty_folders_are_not_listed() {
    let temp = tempfile::tempdir().unwrap();
    let data = fs::canonicalize(temp.path()).unwrap();
    let mut lib = library(&data);
    lib.publish("a", "project", "project/a.md".into(), b"conversation").unwrap();
    lib.save(&data).unwrap();
    fs::remove_file(lib.root.join("project/a.md")).unwrap();

    assert!(folders(&data, Some("project")).unwrap().0.is_empty());
    assert_eq!(folders(&data, Some("project")).unwrap().1, None);
    assert!(documents(&data, "project").unwrap().is_empty());
    assert!(body(&data, "project/a.md").is_err());
    fs::remove_dir(lib.root.join("project")).unwrap();
    assert!(folders(&data, None).unwrap().0.is_empty());
}

#[test]
fn invalid_registered_entries_do_not_hide_healthy_projects_or_documents() {
    let temp = tempfile::tempdir().unwrap();
    let data = fs::canonicalize(temp.path()).unwrap();
    let mut lib = library(&data);
    lib.publish("good", "project", "project/good.md".into(), b"conversation").unwrap();
    for (id, project, relative) in
        [("bad-file", "project", "project/bad.md"), ("bad-project", "other", "other/bad.md")]
    {
        lib.publish(id, project, relative.into(), b"conversation").unwrap();
        fs::remove_file(lib.root.join(relative)).unwrap();
        fs::create_dir(lib.root.join(relative)).unwrap();
    }
    lib.save(&data).unwrap();

    assert_eq!(folders(&data, None).unwrap(), (vec!["project".into()], None));
    assert_eq!(documents(&data, "project").unwrap(), ["good.md"]);
    assert_eq!(body(&data, "project/good.md").unwrap(), "conversation");
    assert!(body(&data, "project/bad.md").is_err());
    assert!(launch_document(&data, "project/bad.md", false).is_err());
    assert!(launch_document(&data, "project/bad.md", true).is_err());

    fs::rename(&lib.root, data.join("old-sessions")).unwrap();
    fs::write(&lib.root, "not a directory").unwrap();
    assert!(folders(&data, None).is_err());
    assert!(documents(&data, "project").is_err());
}

#[cfg(unix)]
#[test]
fn linked_registered_files_and_folders_are_skipped_without_authorizing_reads() {
    let temp = tempfile::tempdir().unwrap();
    let data = fs::canonicalize(temp.path()).unwrap();
    let mut lib = library(&data);
    lib.publish("good", "project", "project/good.md".into(), b"conversation").unwrap();
    lib.publish("bad", "project", "project/link.md".into(), b"conversation").unwrap();
    lib.publish("other", "other", "other/session.md".into(), b"conversation").unwrap();
    lib.save(&data).unwrap();
    let outside = data.join("outside.md");
    fs::write(&outside, "private").unwrap();
    fs::remove_file(lib.root.join("project/link.md")).unwrap();
    std::os::unix::fs::symlink(&outside, lib.root.join("project/link.md")).unwrap();
    fs::rename(lib.root.join("other"), data.join("other")).unwrap();
    std::os::unix::fs::symlink(data.join("other"), lib.root.join("other")).unwrap();

    assert_eq!(folders(&data, None).unwrap(), (vec!["project".into()], None));
    assert_eq!(documents(&data, "project").unwrap(), ["good.md"]);
    for relative in ["project/link.md", "other/session.md"] {
        assert!(body(&data, relative).is_err());
        assert!(launch_document(&data, relative, false).is_err());
        assert!(launch_document(&data, relative, true).is_err());
    }
}

#[test]
fn refreshed_listings_keep_file_presence_and_registration_live() {
    let temp = tempfile::tempdir().unwrap();
    let data = fs::canonicalize(temp.path()).unwrap();
    let mut lib = library(&data);
    lib.publish("a", "one", "one/a.md".into(), b"conversation").unwrap();
    lib.publish("b", "two", "two/b.md".into(), b"conversation").unwrap();
    lib.save(&data).unwrap();

    assert_eq!(folders(&data, None).unwrap().0.len(), 2);
    for _ in 0..10 {
        assert_eq!(documents(&data, "one").unwrap(), ["a.md"]);
        assert_eq!(documents(&data, "two").unwrap(), ["b.md"]);
    }
    fs::remove_file(lib.root.join("two/b.md")).unwrap();
    assert!(documents(&data, "two").unwrap().is_empty());
    assert_eq!(folders(&data, None).unwrap().0, ["one"]);

    lib.entries.remove("a");
    lib.save(&data).unwrap();
    assert!(documents(&data, "one").unwrap().is_empty());
    assert!(body(&data, "one/a.md").is_err());
    assert!(launch_document(&data, "one/a.md", true).is_err());
}
