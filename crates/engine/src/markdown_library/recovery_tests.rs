use super::*;
use crate::test_support::{add, dir, engine};

#[test]
fn regenerating_a_missing_body_finishes_the_progress_checkpoint() {
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let data = home.join("data");
    let mut app = engine(&data, &home);
    app.store.finish_first_run(1).unwrap();
    add(&mut app.store, &[("a", &dir(&home, "project"))]);
    ensure_default(&data).unwrap();
    app.sync().unwrap();
    let path = target(&data, None, Some("claude-code"), Some("a")).unwrap();
    fs::remove_file(&path).unwrap();
    assert_eq!(app.reconcile_markdown().unwrap(), 1);
    assert!(path.is_file());
    assert_eq!(generation(&data).unwrap(), catch_domain::MarkdownGeneration::Current);
    assert!(!data.join(journal::JOURNAL).exists());
}

#[test]
fn excluding_a_hidden_project_during_backfill_retires_even_archived_exports() {
    use catch_domain::ProjectEdit;
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let data = home.join("data");
    let project = dir(&home, "project");
    let mut app = engine(&data, &home);
    app.store.finish_first_run(1).unwrap();
    add(&mut app.store, &[("a", &project), ("b", &project)]);
    app.sync().unwrap();
    for id in ["a", "b"] {
        app.store
            .set_archived(catch_store::FileKey { agent: "claude-code", path: &format!("/{id}.jsonl") }, true)
            .unwrap();
    }
    app.edit(|edit| {
        edit.edit_project(project.to_str().unwrap(), &ProjectEdit { hidden: true, ..Default::default() })
    })
    .unwrap();
    ensure_default(&data).unwrap();
    let mut checks = 0;
    assert_eq!(
        app.reconcile_markdown_until(
            || {
                checks += 1;
                checks > 1
            },
            || {}
        )
        .unwrap(),
        None
    );
    let partial = load(&data).unwrap().unwrap();
    assert_eq!(partial.entries.len(), 1);
    let path = partial.root.join(&partial.entries.values().next().unwrap().relative);
    assert!(path.is_file());
    let note = path.with_file_name("notes.md");
    fs::write(&note, "personal").unwrap();
    assert_eq!(app.edit(|edit| edit.exclude_dir(&project)).unwrap().deleted, 2);
    app.sync().unwrap();
    assert!(load(&data).unwrap().unwrap().entries.is_empty());
    assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
    assert_eq!(fs::read(note).unwrap(), b"personal");
    assert!(!data.join(journal::JOURNAL).exists());
}

#[test]
fn interrupted_backfill_restarts_without_leaving_unregistered_duplicates() {
    const HOME: &str = "CATCH_TEST_MARKDOWN_RECOVERY";
    if let Some(path) = std::env::var_os(HOME) {
        let home = Path::new(&path);
        let data = home.join("data");
        let project = dir(home, "project");
        let mut first = engine(&data, home);
        first.store.finish_first_run(1).unwrap();
        add(&mut first.store, &[("a", &project), ("b", &project), ("c", &project)]);
        first.sync().unwrap();
        ensure_default(&data).unwrap();
        EXIT_AFTER.set(2);
        first.reconcile_markdown().unwrap();
        panic!("the child never reached the second publication");
    }
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let data = home.join("data");
    let project = home.join("project");
    let status = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "markdown_library::recovery_tests::interrupted_backfill_restarts_without_leaving_unregistered_duplicates"])
        .env(HOME, &home)
        .status().unwrap();
    assert_eq!(status.code(), Some(77));
    assert_eq!(load(&data).unwrap().unwrap().entries.len(), 1);
    assert!(data.join(journal::JOURNAL).is_file());
    let mut next = engine(&data, &home);
    next.sync().unwrap();
    let lib = load(&data).unwrap().unwrap();
    assert_eq!(lib.entries.len(), 3);
    let folder = lib.root.join(&lib.entries.values().next().unwrap().relative).parent().unwrap().to_owned();
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 3);
    next.edit(|edit| edit.exclude_dir(&project)).unwrap();
    next.sync().unwrap();
    assert!(!folder.exists());
}

pub(super) fn published() {
    let remaining = EXIT_AFTER.get();
    if remaining == 1 {
        // No destructor or time-based checkpoint runs between publication and exit.
        std::process::exit(77);
    }
    EXIT_AFTER.set(remaining.saturating_sub(1));
}

thread_local! {
    static EXIT_AFTER: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
    static FAULT: std::cell::Cell<Option<(&'static str, io::ErrorKind)>> = const { std::cell::Cell::new(None) };
}

pub(super) fn fault(at: &str) -> io::Result<()> {
    if let Some((phase, error)) = FAULT.get()
        && phase == at
    {
        FAULT.set(None);
        return Err(error.into());
    }
    Ok(())
}

#[test]
fn retry_after_full_disk_or_denied_access_converges_without_losing_the_archive() {
    use catch_domain::MarkdownGeneration;
    for phase in ["body", "manifest", "move", "cleanup"] {
        for error in [io::ErrorKind::StorageFull, io::ErrorKind::PermissionDenied] {
            let temp = tempfile::tempdir().unwrap();
            let home = fs::canonicalize(temp.path()).unwrap();
            let data = home.join("data");
            let project = dir(&home, "project");
            let mut app = engine(&data, &home);
            app.store.finish_first_run(1).unwrap();
            add(&mut app.store, &[("a", &project)]);
            app.sync().unwrap();
            ensure_default(&data).unwrap();
            let moving = matches!(phase, "move" | "cleanup");
            let external = dir(&home, "external");
            if moving {
                app.reconcile_markdown().unwrap();
            }
            FAULT.set(Some((phase, error)));
            if moving {
                assert!(app.edit(|edit| edit.move_markdown_library(&external)).is_err());
            } else {
                assert!(app.reconcile_markdown().is_err());
                assert_eq!(generation(&data).unwrap(), MarkdownGeneration::Failed);
            }
            assert_eq!(FAULT.get(), None);
            assert_eq!(app.reader().search("prompt", 10).unwrap().len(), 1);
            drop(app);
            let mut next = engine(&data, &home);
            next.sync().unwrap();
            if moving {
                next.edit(|edit| edit.move_markdown_library(&external)).unwrap();
                assert_eq!(fs::read_dir(data.join("Catch Sessions")).unwrap().count(), 0);
                assert_eq!(fs::read_dir(&external).unwrap().count(), 2); // .git and library
            }
            let path = target(&data, None, Some("claude-code"), Some("a")).unwrap();
            assert!(fs::read_to_string(&path).unwrap().contains("prompt of a"));
            assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
            assert_eq!(generation(&data).unwrap(), MarkdownGeneration::Current);
            assert!(!data.join(journal::JOURNAL).exists());
        }
    }
}

#[test]
fn a_torn_tail_does_not_hide_a_completed_write_or_claim_a_replacement() {
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let data = dir(&home, "data");
    let root = dir(&home, "library");
    let mut lib = Library { root: root.clone(), ..Default::default() };
    lib.save(&data).unwrap();
    let mut pending = journal::Journal::new(&data);
    for id in ["written", "edited", "replaced"] {
        let doc = Document {
            relative: format!("project/{id}.md").into(),
            inputs: String::new(),
            title: String::new(),
            project: "project".into(),
            suggested: None,
            digest: hash(b"generated"),
        };
        pending.write(&root, id, &doc, b"generated", false).unwrap();
    }
    drop(pending);
    let log = data.join(journal::JOURNAL);
    fs::OpenOptions::new().append(true).open(&log).unwrap().write_all(b"{\"roo").unwrap();
    let edited = root.join("project/edited.md");
    let replaced = root.join("project/replaced.md");
    fs::write(&edited, "annotation").unwrap();
    fs::rename(&replaced, root.join("original")).unwrap();
    fs::write(&replaced, "generated").unwrap();
    lib.finish_cleanup(&data, None).unwrap();
    assert_eq!(lib.entries.keys().collect::<Vec<_>>(), ["written"]);
    assert!(!log.exists());
    assert_eq!(fs::read(edited).unwrap(), b"annotation");
    assert_eq!(fs::read(replaced).unwrap(), b"generated");
}

#[test]
fn exclusion_after_restoring_settings_keeps_annotations_at_both_locations() {
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let data = home.join("data");
    let project = dir(&home, "project");
    let mut app = engine(&data, &home);
    app.store.finish_first_run(1).unwrap();
    ensure_default(&data).unwrap();
    add(&mut app.store, &[("a", &project), ("b", &project)]);
    app.sync().unwrap();
    app.store.back_up_if_due(86_400_000, |_| Ok(u64::MAX)).unwrap();
    let document = |id| target(&data, None, Some("claude-code"), Some(id)).unwrap();
    let original = document("a");
    fs::write(&original, "my note").unwrap();
    app.edit(|edit| edit.move_markdown_library(&dir(&home, "external"))).unwrap();
    let annotation = document("a");
    let generated = document("b");
    app.edit(|edit| edit.set_markdown_generation(false)).unwrap();
    drop(app);
    let settings = data.join("settings.db");
    fs::remove_file(&settings).unwrap();
    let offer = catch_store::recovery_offer(&data, &settings).unwrap().unwrap();
    catch_store::recover(&data, &settings, &offer, 172_800_000).unwrap();
    let mut next = engine(&data, &home);
    // This fixture indexes parsed records directly and has no adapter to replay the archive.
    crate::test_support::index(&mut next.store, &[("a", &project), ("b", &project)]);
    next.sync().unwrap();
    assert_eq!(document("a"), annotation);
    next.edit(|edit| edit.exclude_dir(&project)).unwrap();
    next.sync().unwrap();
    assert!(load(&data).unwrap().unwrap().entries.is_empty());
    assert!(!generated.exists());
    assert_eq!(fs::read(annotation).unwrap(), b"my note");
    assert_eq!(fs::read(original).unwrap(), b"my note");
}

#[test]
fn replay_cleans_an_interrupted_private_write_but_skips_an_occupied_destination() {
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let data = dir(&home, "data");
    let root = dir(&home, "library");
    let mut lib = Library { root: root.clone(), ..Default::default() };
    lib.save(&data).unwrap();
    let mut pending = journal::Journal::new(&data);
    for id in ["partial", "occupied", "unproven", "unreadable"] {
        let doc = Document {
            relative: format!("project/{id}.md").into(),
            inputs: String::new(),
            title: String::new(),
            project: "project".into(),
            suggested: None,
            digest: hash(b"generated"),
        };
        pending.write(&root, id, &doc, b"generated", false).unwrap();
    }
    drop(pending);
    let log = data.join(journal::JOURNAL);
    let intents = fs::read_to_string(&log).unwrap();
    let temporary = |index| {
        let record: serde_json::Value = serde_json::from_str(intents.lines().nth(index).unwrap()).unwrap();
        root.join("project").join(record["temporary"].as_str().unwrap())
    };
    let stage = temporary(0);
    fs::rename(root.join("project/partial.md"), &stage).unwrap();
    fs::write(&stage, "gen").unwrap();
    let occupied = root.join("project/occupied.md");
    // A link shares the destination's permissions. Cleanup only needs its identity.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&occupied, fs::Permissions::from_mode(0o000)).unwrap();
    }
    fs::remove_file(&occupied).unwrap();
    fs::create_dir(&occupied).unwrap();
    let proof = temporary(2).with_extension("pin");
    if proof.exists() {
        fs::remove_file(proof).unwrap();
    }
    let unreadable = root.join("project/unreadable.md");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&unreadable, fs::Permissions::from_mode(0o000)).unwrap();
    }
    // Elevated processes may still be able to read mode 000.
    let can_read = fs::File::open(&unreadable).is_ok();
    if can_read {
        fs::remove_file(&unreadable).unwrap();
    }
    // Even a matching identity and digest cannot prove ownership after the last reference is lost.
    lib.finish_cleanup(&data, None).unwrap();
    assert!(!stage.exists());
    assert!(!temporary(1).with_extension("pin").exists());
    assert!(!temporary(3).with_extension("pin").exists());
    assert_eq!(unreadable.exists(), !can_read);
    assert!(occupied.is_dir());
    assert!(lib.entries.is_empty());
    assert_eq!(fs::read(root.join("project/unproven.md")).unwrap(), b"generated");
    assert!(!log.exists());
}
