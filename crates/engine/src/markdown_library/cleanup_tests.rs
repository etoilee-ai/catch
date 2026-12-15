use super::*;
use crate::test_support::{add, dir, engine};
use catch_domain::DataPreview;

#[test]
fn preview_rejects_stale_content_and_cleanup_keeps_edits_and_unrelated_files() {
    for all in [true, false] {
        let temp = tempfile::tempdir().unwrap();
        let home = fs::canonicalize(temp.path()).unwrap();
        let data = home.join("data");
        let mut app = engine(&data, &home);
        app.store.finish_first_run(1).unwrap();
        ensure_default(&data).unwrap();
        let project = dir(&home, "project");
        add(&mut app.store, &[("a", &project), ("b", &project)]);
        app.sync().unwrap();
        let inspect = |app: &crate::Engine| {
            cleanup::inspect(
                app.reader(),
                &data,
                if all { DataPreview::All } else { DataPreview::Markdown },
                None,
            )
            .unwrap()
        };
        let before = inspect(&app);
        assert_eq!((before.sessions, before.files, before.unchanged), (2, 2, 2));
        let a = target(&data, None, Some("claude-code"), Some("a")).unwrap();
        let b = target(&data, None, Some("claude-code"), Some("b")).unwrap();
        let notes = a.with_file_name("unrelated.md");
        fs::write(&a, "edited").unwrap();
        fs::write(&notes, "mine").unwrap();
        assert!(app.edit(|e| e.clean_data(all, &before.confirmation.unwrap())).is_err());
        assert!(b.exists());
        let plan = inspect(&app);
        assert_eq!(plan.unchanged, 1);
        app.edit(|e| e.clean_data(all, &plan.confirmation.unwrap())).unwrap();
        drop(app);
        let mut app = engine(&data, &home);
        app.sync().unwrap();
        assert_eq!(fs::read_to_string(a).unwrap(), "edited");
        assert_eq!(fs::read_to_string(notes).unwrap(), "mine");
        assert!(!b.exists());
        let after = inspect(&app);
        assert_eq!(after.paused, all);
        assert_eq!(after.sessions, if all { 0 } else { 2 });
        if all {
            assert!(app.reader().first_run_done().unwrap());
            app.edit(|e| {
                e.resume_collection()?;
                Ok(())
            })
            .unwrap();
            assert!(!inspect(&app).paused);
        } else {
            assert_eq!(generation(&data).unwrap(), catch_domain::MarkdownGeneration::Paused);
        }
    }
}

#[test]
fn cleanup_follows_a_moved_library_and_rejects_a_replaced_file_before_destructive_work() {
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let data = home.join("profile");
    let mut app = engine(&data, &home);
    app.store.finish_first_run(1).unwrap();
    ensure_default(&data).unwrap();
    add(&mut app.store, &[("one", &dir(&home, "project"))]);
    app.sync().unwrap();
    let parent = dir(&home, "export");
    let moved = app.edit(|edit| edit.move_markdown_library(&parent)).unwrap();
    let preview = cleanup::inspect(app.reader(), &data, DataPreview::All, None).unwrap();
    assert_eq!(preview.library.as_deref(), Some(moved.as_str()));
    let path = target(&data, None, Some("claude-code"), Some("one")).unwrap();
    assert_eq!(preview.markdown_bytes, fs::metadata(&path).unwrap().len());
    let offline = parent.join("offline");
    fs::rename(&moved, &offline).unwrap();
    assert!(cleanup::inspect(app.reader(), &data, DataPreview::All, None).is_err());
    assert!(app.edit(|edit| edit.clean_data(true, preview.confirmation.as_ref().unwrap())).is_err());
    let mut lib = load(&data).unwrap().unwrap();
    assert_eq!(lib.entries.len(), 1);
    lib.retire(&lib.entries.values().next().unwrap().clone());
    assert!(lib.finish_cleanup(&data, None).is_err());
    assert_eq!(lib.cleanup.len(), 1);
    fs::rename(&offline, &moved).unwrap();
    let saved = path.with_extension("saved");
    fs::rename(&path, &saved).unwrap();
    fs::create_dir(&path).unwrap();
    let token = preview.confirmation.unwrap();
    assert!(app.edit(|edit| edit.clean_data(true, &token)).is_err());
    assert!(!app.reader().collection_paused().unwrap());
    fs::remove_dir(&path).unwrap();
    fs::rename(&saved, &path).unwrap();
    app.edit(|edit| edit.clean_data(true, &token)).unwrap();
    assert!(!path.exists());
    app.store.reconcile_input_receipts().unwrap();
}

#[test]
fn preview_includes_outstanding_removals_at_the_previous_library_root() {
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let data = home.join("data");
    let mut app = engine(&data, &home);
    app.store.finish_first_run(1).unwrap();
    ensure_default(&data).unwrap();
    add(&mut app.store, &[("one", &dir(&home, "project"))]);
    app.sync().unwrap();
    let path = target(&data, None, Some("claude-code"), Some("one")).unwrap();
    let size = fs::metadata(&path).unwrap().len();
    let mut lib = load(&data).unwrap().unwrap();
    let (_, old) = lib.entries.pop_first().unwrap();
    lib.retire(&old);
    lib.root = dir(&home, "new");
    lib.save(&data).unwrap();
    let original = lib.cleanup[0].root.clone();
    let offline = home.join("offline");
    fs::rename(&original, &offline).unwrap();
    app.store.set_collection_paused(true).unwrap();
    assert!(cleanup::inspect(app.reader(), &data, DataPreview::All, None).is_err());
    let partial = cleanup::inspect(app.reader(), &data, DataPreview::Storage, None).unwrap();
    assert!(partial.paused && partial.archive_bytes > 0);
    assert_eq!(partial.unavailable_libraries, vec![original.to_string_lossy().into_owned()]);
    fs::rename(&offline, &original).unwrap();
    let preview = || cleanup::inspect(app.reader(), &data, DataPreview::Markdown, None).unwrap();
    let plan = preview();
    assert_eq!((plan.files, plan.unchanged, plan.unchanged_bytes), (1, 1, size));
    assert_eq!(plan.previous_libraries.len(), 1);
    let token = plan.confirmation.unwrap();
    fs::write(&path, "edited").unwrap();
    assert_eq!(preview().unchanged, 0);
    assert!(app.edit(|edit| edit.clean_data(false, &token)).is_err());
    assert!(path.exists());
}

#[test]
fn markdown_cleanup_ignores_archive_changes_but_cannot_authorize_archive_deletion() {
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let data = home.join("profile");
    let mut app = engine(&data, &home);
    app.store.finish_first_run(1).unwrap();
    ensure_default(&data).unwrap();
    let token =
        cleanup::inspect(app.reader(), &data, DataPreview::Markdown, None).unwrap().confirmation.unwrap();
    assert!(app.edit(|e| e.clean_data(true, &token)).is_err());
    let full = cleanup::inspect(app.reader(), &data, DataPreview::All, None).unwrap().confirmation.unwrap();
    let project = dir(&home, "p");
    add(&mut app.store, &[("new", &project)]);
    assert!(app.edit(|e| e.clean_data(true, &full)).is_err());
    app.edit(|e| e.clean_data(false, &token)).unwrap();
    assert_eq!(cleanup::inspect(app.reader(), &data, DataPreview::All, None).unwrap().sessions, 1);
}

#[test]
fn file_digest_is_compatible_with_manifests_and_reads_bounded_chunks() {
    struct Bounded<'a>(&'a [u8]);
    impl io::Read for Bounded<'_> {
        fn read_to_end(&mut self, _: &mut Vec<u8>) -> io::Result<usize> {
            panic!("a user-edited file must not be buffered in full");
        }
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            assert!(buf.len() <= 64 * 1024);
            self.0.read(buf)
        }
    }
    for n in [0, 37, 1024, 500_003] {
        let bytes = vec![13; n];
        assert_eq!(stream_hash(Bounded(&bytes)).unwrap(), hash(&bytes));
    }
}

#[test]
fn a_cleanup_record_must_identify_whether_it_contains_edits() {
    let record = serde_json::json!({"root":"library","relative":"project/a.md","digest":hash(b"mine")});
    assert!(serde_json::from_value::<OldFile>(record).is_err());
}
