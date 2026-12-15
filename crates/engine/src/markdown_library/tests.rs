use super::*;
use crate::test_support::{add, dir, engine};

#[test]
fn metadata_edits_skip_library_scans_but_a_project_rename_refreshes_the_document() {
    use catch_domain::{ChatRunEvent, ProjectChange};
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let data = home.join("data");
    let project = dir(&home, "project");
    let mut engine = engine(&data, &home);
    engine.store.finish_first_run(1).unwrap();
    ensure_default(&data).unwrap();
    add(&mut engine.store, &[("a", &project)]);
    engine.sync().unwrap();
    let path = target(&data, None, Some("claude-code"), Some("a")).unwrap();
    fs::remove_file(&path).unwrap();
    let event = ChatRunEvent::Started { agent: "claude-code".into(), session_id: "a".into(), at: 2 };
    engine.edit(|edit| edit.record_chat_run(&event)).unwrap();
    engine
        .edit(|edit| {
            edit.view_chat("claude-code", "a")?;
            edit.finish_first_run()
        })
        .unwrap();
    let id = crate::test_support::project_of(&engine, "a");
    engine.edit(|edit| edit.change_project(&id, vec![ProjectChange::Purpose(Some("notes".into()))])).unwrap();
    assert!(!engine.sync().unwrap().changed);
    assert!(!path.exists(), "metadata-only edits should not republish missing files");

    engine.edit(|edit| edit.change_project(&id, vec![ProjectChange::Name(Some("Renamed".into()))])).unwrap();
    engine.sync().unwrap();
    let next = target(&data, None, Some("claude-code"), Some("a")).unwrap();
    assert!(fs::read_to_string(next).unwrap().contains("Renamed"));
}

#[test]
fn conversation_documents_keep_words_without_tool_calls_or_generated_file_lists() {
    use catch_domain::{Event, ParsedRecord, WriteAction};
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let data = home.join("data");
    let project = dir(&home, "project");
    let mut engine = engine(&data, &home);
    engine.store.finish_first_run(1).unwrap();
    ensure_default(&data).unwrap();
    crate::test_support::add_records(
        &mut engine.store,
        "reading",
        &[ParsedRecord {
            session_id: Some("reading".into()),
            cwd: Some(project.to_string_lossy().into_owned()),
            at: Some(1),
            events: vec![
                Event::Prompt { text: "Please investigate the failure".into() },
                Event::ToolCall {
                    name: "run_command".into(),
                    target: Some("printf private-tool-noise".into()),
                    writes: None,
                },
                Event::FileWritten { path: "notes.md".into(), action: WriteAction::Created },
                Event::Reply { text: "The command returned an error; keep this explanation.".into() },
            ],
            ..Default::default()
        }],
    );
    engine.reconcile_markdown().unwrap();
    let document = target(&data, None, Some("claude-code"), Some("reading")).unwrap();
    let body = fs::read_to_string(&document).unwrap();
    assert!(body.contains("Please investigate the failure"));
    assert!(body.contains("The command returned an error; keep this explanation."));
    assert!(!body.contains("private-tool-noise"), "tool commands stay outside the reading document");
    assert!(!body.contains("Files written"), "generated appendices stay outside the reading document");
    assert_eq!(engine.reader().recorded_tools("claude-code", "reading").unwrap().len(), 1);
}

#[test]
fn upgrading_the_reading_format_preserves_hand_edits_and_unlinked_files() {
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let data = home.join("data");
    let project = dir(&home, "project");
    let mut engine = engine(&data, &home);
    engine.store.finish_first_run(1).unwrap();
    ensure_default(&data).unwrap();
    add(&mut engine.store, &[("a", &project), ("b", &project)]);
    engine.reconcile_markdown().unwrap();
    let a = target(&data, None, Some("claude-code"), Some("a")).unwrap();
    let b = target(&data, None, Some("claude-code"), Some("b")).unwrap();
    let mut old = load(&data).unwrap().unwrap();
    for entry in old.entries.values_mut() {
        entry.inputs = "previous-format".into();
        entry.digest = hash(b"old generated format");
        fs::write(old.root.join(&entry.relative), "old generated format").unwrap();
    }
    old.save(&data).unwrap();
    fs::write(&a, "my handwritten annotation").unwrap();
    let note = old.root.join("notes/manual.md");
    fs::create_dir_all(note.parent().unwrap()).unwrap();
    fs::write(&note, "my own file").unwrap();
    assert_eq!(engine.reconcile_markdown().unwrap(), 2);
    assert_eq!(fs::read_to_string(&a).unwrap(), "my handwritten annotation");
    assert_ne!(target(&data, None, Some("claude-code"), Some("a")).unwrap(), a);
    assert_eq!(target(&data, None, Some("claude-code"), Some("b")).unwrap(), b);
    assert_eq!(engine.reconcile_markdown().unwrap(), 0);
    assert_eq!(fs::read_to_string(note).unwrap(), "my own file");
}

#[test]
fn sync_moves_edited_documents_then_regroups_and_purges_only_owned_files() {
    let root = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(root.path()).unwrap();
    let data = home.join("store");
    let first = dir(&home, "first");
    let second = dir(&home, "second");
    let lib_root = home.join("library");
    fs::create_dir(&lib_root).unwrap();
    let mut engine = engine(&data, &home);
    engine.store.finish_first_run(1).unwrap();
    Library { root: lib_root.clone(), ..Default::default() }.save(&data).unwrap();
    add(&mut engine.store, &[("a", &first), ("b", &second)]);
    engine.sync().unwrap();
    let find = |id| target(&data, None, Some("claude-code"), Some(id)).unwrap();
    let old = find("a");
    assert!(old.starts_with(target(&data, Some(first.to_str().unwrap()), None, None).unwrap()));
    engine
        .edit(|edit| {
            edit.change_project(first.to_str().unwrap(), vec![catch_domain::ProjectChange::Hidden(true)])
        })
        .unwrap();
    engine.sync().unwrap();
    assert!(old.is_file(), "hiding a project keeps its library documents");
    assert_eq!(find("a"), old);
    fs::write(&old, "my annotations").unwrap();
    let extra = lib_root.join("private-note.md");
    fs::write(&extra, "leave here").unwrap();
    let occupied = home.join("occupied");
    fs::create_dir_all(occupied.join("Catch Sessions")).unwrap();
    fs::write(occupied.join("Catch Sessions/file"), "leave here").unwrap();
    assert!(engine.edit(|edit| edit.move_markdown_library(&occupied)).is_err());
    assert_eq!(find("a"), old);
    let destination = engine.edit(|edit| edit.move_markdown_library(&home)).unwrap();
    assert!(find("a").starts_with(&destination));
    assert_eq!(fs::read_to_string(find("a")).unwrap(), "my annotations");
    assert!(extra.is_file());
    assert_eq!(fs::read_to_string(&old).unwrap(), "my annotations");
    engine.edit(|edit| edit.assign_session("claude-code", "a", second.to_str())).unwrap();
    let annotated = find("a");
    engine.sync().unwrap();
    assert_ne!(find("a"), annotated);
    assert_eq!(fs::read_to_string(annotated).unwrap(), "my annotations");
    assert!(find("a").starts_with(find("b").parent().unwrap()));
    let generated = find("a");
    engine.edit(|edit| edit.exclude_dir(&first)).unwrap();
    engine.sync().unwrap();
    assert!(!generated.exists());
    assert!(find("b").is_file());
}

#[test]
fn updating_a_hand_edited_file_keeps_its_text_and_the_new_generated_copy() {
    let root = tempfile::tempdir().unwrap();
    let mut lib = Library { root: fs::canonicalize(root.path()).unwrap(), ..Default::default() };
    let relative = PathBuf::from("project/test.md");
    lib.publish("id", "project", relative.clone(), b"first").unwrap();
    fs::write(lib.root.join(&relative), "annotated").unwrap();
    lib.publish("id", "project", relative.clone(), b"next").unwrap();
    assert_eq!(fs::read(lib.root.join(&relative)).unwrap(), b"annotated");
    assert_eq!(fs::read(lib.root.join(&lib.entries["id"].relative)).unwrap(), b"next");
    assert_ne!(relative, lib.entries["id"].relative);
}

#[cfg(unix)]
#[test]
fn a_link_substituted_for_a_project_cannot_redirect_writes_or_cleanup() {
    let root = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(root.path()).unwrap();
    let library = home.join("library");
    let elsewhere = home.join("elsewhere");
    fs::create_dir(&library).unwrap();
    fs::create_dir(&elsewhere).unwrap();
    std::os::unix::fs::symlink(&elsewhere, library.join("project")).unwrap();
    assert!(file(&library, Path::new("project/test.md"), true).is_err());
    assert!(file(&library, Path::new("../test.md"), true).is_err());
    assert_eq!(fs::read_dir(elsewhere).unwrap().count(), 0);
}

#[test]
fn interrupted_moves_recover_before_and_after_publishing_the_directory() {
    for published in [false, true] {
        let temp = tempfile::tempdir().unwrap();
        let home = fs::canonicalize(temp.path()).unwrap();
        let origin = dir(&home, "library");
        let data = dir(&home, "data");
        let destination = home.join("Catch Sessions");
        let mut lib = Library { root: origin.clone(), ..Default::default() };
        let relative = PathBuf::from("project/a.md");
        lib.publish("a", "project", relative.clone(), b"hello").unwrap();
        let pending = lib.prepare_move(&data, destination.clone()).unwrap();
        fs::write(file(&pending.stage, &relative, true).unwrap(), b"hello").unwrap();
        let note = pending.stage.join("my-note.txt");
        fs::write(&note, "mine").unwrap();
        if published {
            fs::rename(&pending.stage, &destination).unwrap();
        }
        let mut reloaded = load(&data).unwrap().unwrap();
        reloaded.migrate(&data, &home, None).unwrap();
        assert_eq!(reloaded.root, destination);
        assert_eq!(fs::read(destination.join(relative)).unwrap(), b"hello");
        assert_eq!(
            fs::read(if published { destination.join("my-note.txt") } else { note }).unwrap(),
            b"mine"
        );
    }
}

#[test]
fn an_append_replays_only_the_changed_conversation() {
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let data = home.join("data");
    let project = dir(&home, "project");
    let library = dir(&home, "library");
    let mut engine = engine(&data, &home);
    engine.store.finish_first_run(1).unwrap();
    Library { root: library, ..Default::default() }.save(&data).unwrap();
    add(&mut engine.store, &[("a", &project), ("b", &project)]);
    engine.sync().unwrap();
    assert_eq!(engine.reconcile_markdown().unwrap(), 0);
    crate::test_support::add_records(
        &mut engine.store,
        "a",
        &[catch_domain::ParsedRecord {
            session_id: Some("a".into()),
            at: Some(2),
            events: vec![catch_domain::Event::Prompt { text: "new message".into() }],
            ..Default::default()
        }],
    );
    assert_eq!(engine.reconcile_markdown().unwrap(), 1);
    let path = target(&data, None, Some("claude-code"), Some("a")).unwrap();
    assert!(fs::read_to_string(path).unwrap().contains("new message"));
}

#[test]
fn locating_a_conversation_uses_its_manifest_entry_and_rejects_missing_files() {
    let temp = tempfile::tempdir().unwrap();
    let data = fs::canonicalize(temp.path()).unwrap();
    let root = data.join("sessions");
    fs::create_dir(&root).unwrap();
    let mut lib = Library { root: root.clone(), ..Default::default() };
    lib.publish(&key("first-agent", "same-id"), "project", "renamed/notes.md".into(), b"first").unwrap();
    lib.publish(&key("second-agent", "same-id"), "other", "other/notes.md".into(), b"other").unwrap();
    fs::write(root.join("renamed/notes.md"), "my annotations").unwrap();
    lib.publish(&key("first-agent", "same-id"), "project", "new-name/notes.md".into(), b"next").unwrap();
    lib.save(&data).unwrap();
    assert_eq!(
        browser::conversation(&data, "first-agent", "same-id").unwrap(),
        ("project".into(), "renamed/notes (2).md".into())
    );
    assert_eq!(
        browser::conversation(&data, "second-agent", "same-id").unwrap(),
        ("other".into(), "other/notes.md".into())
    );
    assert!(browser::conversation(&data, "first-agent", "unknown").is_err());
    fs::remove_file(root.join("renamed/notes (2).md")).unwrap();
    assert!(browser::conversation(&data, "first-agent", "same-id").is_err());
    assert_eq!(fs::read_to_string(root.join("renamed/notes.md")).unwrap(), "my annotations");
}

#[test]
fn project_browsing_lists_only_its_folders_and_settings_keeps_the_whole_library() {
    let temp = tempfile::tempdir().unwrap();
    let data = fs::canonicalize(temp.path()).unwrap();
    drop(catch_store::Writer::open(&data).unwrap());
    let root = data.join("sessions");
    fs::create_dir(&root).unwrap();
    let mut lib = Library { root: root.clone(), ..Default::default() };
    lib.publish("a", "selected", "first/a.md".into(), b"first").unwrap();
    lib.publish("b", "selected", "renamed/b.md".into(), b"second").unwrap();
    lib.publish("c", "other", "other/c.md".into(), b"other").unwrap();
    fs::create_dir(root.join("manual")).unwrap();
    lib.save(&data).unwrap();

    let (folders, initial) = folder_paths(&data, Some("selected")).unwrap();
    assert_eq!(folders, ["first", "renamed"]);
    assert_eq!(initial.as_deref(), Some("first"));
    assert_eq!(
        folder_paths(&data, None).unwrap(),
        (vec!["first".into(), "other".into(), "renamed".into()], None)
    );
    assert_eq!(folder_paths(&data, Some("unknown")).unwrap(), (vec![], None));
    fs::remove_dir_all(root.join("first")).unwrap();
    fs::remove_dir_all(root.join("renamed")).unwrap();
    assert_eq!(folder_paths(&data, Some("selected")).unwrap(), (vec![], None));
}

#[test]
fn a_profile_upgrade_backfills_history_and_keeps_a_pause_across_restart() {
    use catch_domain::MarkdownGeneration::*;
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let data = home.join("data");
    let project = dir(&home, "project");
    let mut old = engine(&data, &home);
    old.store.finish_first_run(1).unwrap();
    add(&mut old.store, &[("a", &project), ("b", &project)]);
    old.sync().unwrap();
    assert_eq!(location(&data).unwrap(), None);
    drop(old);

    let mut upgraded = engine(&data, &home);
    ensure_default(&data).unwrap();
    assert_eq!(load(&data).unwrap().unwrap().root, data.join("Catch Sessions"));
    let mut checks = 0;
    let result = upgraded
        .reconcile_markdown_until(
            || {
                checks += 1;
                checks > 1
            },
            || {},
        )
        .unwrap();
    assert_eq!(result, None);
    assert_eq!(generation(&data).unwrap(), Generating { checked: 1, total: 2 });
    let partial = load(&data).unwrap().unwrap();
    assert_eq!(partial.entries.len(), 1);
    let first = partial.entries.values().next().unwrap();
    assert!(partial.root.join(&first.relative).is_file());
    upgraded.edit(|edit| edit.set_markdown_generation(false)).unwrap();
    drop(upgraded);

    let mut restarted = engine(&data, &home);
    ensure_default(&data).unwrap();
    restarted.sync().unwrap();
    assert_eq!(generation(&data).unwrap(), Paused);
    assert_eq!(load(&data).unwrap().unwrap().entries.len(), 1);
    restarted.edit(|edit| edit.set_markdown_generation(true)).unwrap();
    restarted.sync().unwrap();
    assert_eq!(generation(&data).unwrap(), Current);
    assert_eq!(load(&data).unwrap().unwrap().entries.len(), 2);
    let first = target(&data, None, Some("claude-code"), Some("a")).unwrap();
    restarted.edit(|edit| edit.set_markdown_generation(false)).unwrap();
    restarted.edit(|edit| edit.exclude_dir(&project)).unwrap();
    restarted.sync().unwrap();
    assert!(!first.exists());
    assert_eq!(generation(&data).unwrap(), Paused);
}

#[test]
fn default_setup_preserves_existing_locations_and_unrelated_directories() {
    use catch_domain::MarkdownGeneration;
    let temp = tempfile::tempdir().unwrap();
    let data = fs::canonicalize(temp.path()).unwrap();
    let occupied = dir(&data, "Catch Sessions");
    let note = occupied.join("note.md");
    fs::write(&note, "mine").unwrap();
    ensure_default(&data).unwrap();
    assert_eq!(load(&data).unwrap().unwrap().root, data.join("Catch Sessions (2)"));
    assert_eq!(fs::read_to_string(note).unwrap(), "mine");

    let custom = dir(&data, "custom");
    let legacy = serde_json::to_vec(&serde_json::json!({ "root":custom })).unwrap();
    fs::write(data.join(MANIFEST), &legacy).unwrap();
    ensure_default(&data).unwrap();
    assert_eq!(fs::read(data.join(MANIFEST)).unwrap(), legacy);
    let lib = load(&data).unwrap().unwrap();
    assert_eq!(lib.root, custom);
    assert_eq!(lib.generation, MarkdownGeneration::Preparing);
}

fn folder_paths(data: &Path, project: Option<&str>) -> Result<(Vec<String>, Option<String>)> {
    let reader = catch_store::Reader::open(data)?;
    let result = browser::folders(&reader, data, project)?;
    Ok((result.folders.into_iter().map(|folder| folder.path).collect(), result.initial))
}

#[test]
fn exported_reply_stages_belong_only_to_their_own_assistant_blocks() {
    use catch_domain::{ChatReplyStage, Event, ParsedRecord};
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let data = home.join("data");
    let project = dir(&home, "project");
    let mut engine = engine(&data, &home);
    engine.store.finish_first_run(1).unwrap();
    ensure_default(&data).unwrap();
    let record = |stage, events| ParsedRecord {
        session_id: Some("stages".into()),
        cwd: Some(project.to_string_lossy().into_owned()),
        reply_stage: stage,
        events,
        ..Default::default()
    };
    crate::test_support::add_records(
        &mut engine.store,
        "stages",
        &[
            record(
                Some(ChatReplyStage::Interim),
                vec![Event::Prompt { text: "go".into() }, Event::Reply { text: "🙂".into() }],
            ),
            record(Some(ChatReplyStage::Final), vec![Event::Reply { text: "done".into() }]),
            record(None, vec![Event::Reply { text: "legacy".into() }]),
        ],
    );
    engine.reconcile_markdown().unwrap();
    let document = target(&data, None, Some("claude-code"), Some("stages")).unwrap();
    let body = fs::read_to_string(document).unwrap();
    assert!(body.contains("catch:message user - 2 -->"));
    assert!(body.contains("catch:message assistant - 2 interim -->"));
    assert!(body.contains("catch:message assistant - 4 final -->"));
    assert!(body.contains("catch:message assistant - 6 -->"));
}

#[test]
fn first_run_waits_for_entry_and_respects_the_export_choice() {
    for enabled in [true, false] {
        let temp = tempfile::tempdir().unwrap();
        let home = fs::canonicalize(temp.path()).unwrap();
        let data = home.join("data");
        let mut app = engine(&data, &home);
        ensure_default(&data).unwrap();
        add(&mut app.store, &[("a", &dir(&home, "project"))]);
        app.sync().unwrap();
        assert!(load(&data).unwrap().unwrap().entries.is_empty());
        assert!(!data.join("Catch Sessions/AGENTS.md").exists());
        if !enabled {
            app.edit(|edit| edit.set_markdown_generation(false)).unwrap();
        }
        app.edit(|edit| {
            edit.finish_first_run()?;
            Ok(())
        })
        .unwrap();
        app.sync().unwrap();
        assert_eq!(load(&data).unwrap().unwrap().entries.len(), usize::from(enabled));
        assert_eq!(data.join("Catch Sessions/AGENTS.md").is_file(), enabled);
    }
}

#[test]
fn library_guide_is_not_a_conversation_and_preserves_edits_on_move() {
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let data = home.join("data");
    let mut engine = engine(&data, &home);
    engine.store.finish_first_run(1).unwrap();
    ensure_default(&data).unwrap();
    engine.reconcile_markdown().unwrap();
    let guide = data.join("Catch Sessions/AGENTS.md");
    let text = fs::read_to_string(&guide).unwrap();
    assert!(text.contains("line number"));
    assert!(load(&data).unwrap().unwrap().entries.is_empty());
    fs::write(&guide, "my notes").unwrap();
    ensure_default(&data).unwrap();
    engine.reconcile_markdown().unwrap();
    let parent = dir(&home, "external");
    engine.edit(|edit| edit.move_markdown_library(&parent)).unwrap();
    assert_eq!(fs::read_to_string(guide).unwrap(), "my notes");
    assert_eq!(fs::read_to_string(parent.join("Catch Sessions/AGENTS.md")).unwrap(), text);
}
