use super::*;
use crate::test_support::{add, dir, engine};
use catch_domain::SourceSessionTitle;
use catch_store::MarkdownSession;
use chrono::{Local, TimeZone};

#[test]
fn dates_are_local_and_headings_stay_readable_without_leaking_identifiers_or_secrets() {
    let mut session = MarkdownSession {
        agent: "codex".into(),
        session_id: "01a-test".into(),
        project_id: String::new(),
        project_name: None,
        source_title: None,
        first_prompt: None,
        progress: String::new(),
        started_at: Some(Local.with_ymd_and_hms(2026, 12, 12, 0, 7, 0).unwrap().timestamp_millis()),
    };
    assert_eq!(naming::name(&session).filename, "2026-12-12 未命名会话 00-07.md");
    session.source_title = Some(session.session_id.clone());
    session.first_prompt = Some("  修复 / 路径问题。补充细节\n第二行".into());
    assert_eq!(naming::name(&session).filename, "2026-12-12 修复 路径问题.md");
    session.source_title = Some("配置: API_KEY=abc123def456".into());
    let name = naming::name(&session);
    assert_eq!(name.title, "配置: API_KEY=[REDACTED]");
    assert_eq!(name.filename, "2026-12-12 配置 API_KEY=[REDACTED].md");
    session.source_title = Some("🙂".repeat(160));
    assert!(naming::name(&session).filename.len() < 240);
    session.started_at = None;
    session.source_title = Some("CON.txt".into());
    assert_eq!(naming::name(&session).filename, "_CON.txt.md");
    session.source_title = None;
    session.first_prompt = None;
    assert_eq!(naming::name(&session).filename, "未命名会话.md");
}

#[test]
fn legacy_paths_upgrade_on_resume_then_track_title_changes_and_preserve_manual_copies() {
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let data = home.join("data");
    let project = dir(&home, "project");
    let mut engine = engine(&data, &home);
    engine.store.finish_first_run(1).unwrap();
    ensure_default(&data).unwrap();
    add(&mut engine.store, &[("a", &project), ("b", &project)]);
    engine.sync().unwrap();
    let mut lib = load(&data).unwrap().unwrap();
    let mut originals = Vec::new();
    for sid in ["a", "b"] {
        let id = key("claude-code", sid);
        let entry = lib.entries.get_mut(&id).unwrap();
        let old = entry.relative.with_file_name(format!("Undated {sid} - {}.md", &id[..12]));
        let path = lib.root.join(&old);
        fs::rename(lib.root.join(&entry.relative), &path).unwrap();
        entry.relative = old;
        entry.suggested = None;
        entry.inputs.clear();
        entry.title.clear();
        originals.push(path);
    }
    let folder = originals[0].parent().unwrap();
    fs::write(&originals[1], "handwritten notes").unwrap();
    lib.generation = catch_domain::MarkdownGeneration::Paused;
    lib.save(&data).unwrap();
    let rename = |engine: &mut crate::Engine, sid: &str, title: &str| {
        engine
            .store
            .archive_session_titles(
                "claude-code",
                &[SourceSessionTitle { session_id: sid.into(), text: title.into() }],
            )
            .unwrap();
        engine.sync().unwrap();
    };
    rename(&mut engine, "a", "优化阅读");
    rename(&mut engine, "b", "优化阅读");
    assert!(originals[0].is_file());
    let listing = browser::folders(engine.reader(), &data, None).unwrap();
    assert!(listing.files.values().all(|(_, title)| title == "优化阅读"));
    let date = chrono::DateTime::from_timestamp_millis(1)
        .unwrap()
        .with_timezone(&Local)
        .format("%Y-%m-%d")
        .to_string();
    let occupied = folder.join(format!("{date} 优化阅读.md"));
    fs::write(&occupied, "personal note").unwrap();
    engine.edit(|edit| edit.set_markdown_generation(true)).unwrap();
    engine.sync().unwrap();
    let find = |sid| target(&data, None, Some("claude-code"), Some(sid)).unwrap();
    let mut paths = [find("a"), find("b")];
    paths.sort();
    assert_eq!(
        paths,
        [folder.join(format!("{date} 优化阅读 (2).md")), folder.join(format!("{date} 优化阅读 (3).md"))]
    );
    assert_eq!(fs::read_to_string(&occupied).unwrap(), "personal note");
    assert!(!originals[0].exists());
    assert_eq!(fs::read_to_string(&originals[1]).unwrap(), "handwritten notes");
    assert_eq!(engine.reconcile_markdown().unwrap(), 0);
    let a = find("a");
    let b = find("b");
    rename(&mut engine, "a", "已改标题");
    assert_eq!(find("b"), b);
    assert!(!a.exists());
    assert_eq!(find("a"), folder.join(format!("{date} 已改标题.md")));
    assert!(fs::read_to_string(find("a")).unwrap().contains("# 已改标题\n"));
    let manual = folder.join("我的文件.md");
    fs::rename(find("a"), &manual).unwrap();
    let original_bytes = fs::read(&manual).unwrap();
    rename(&mut engine, "a", "新会话标题");
    assert_eq!(fs::read(manual).unwrap(), original_bytes);
    assert_eq!(find("a"), folder.join(format!("{date} 新会话标题.md")));
    assert_eq!(engine.reconcile_markdown().unwrap(), 0);
}

#[test]
fn occupied_names_include_directories_missing_registrations_and_dangling_links() {
    let temp = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(temp.path()).unwrap();
    let mut lib = Library { root: root.clone(), ..Default::default() };
    let folder = dir(&root, "project");
    fs::create_dir(folder.join("notes.md")).unwrap();
    let reserved = [publish::reservation(Path::new("project/notes (2).md"))].into_iter().collect();
    #[cfg(unix)]
    std::os::unix::fs::symlink(root.join("outside"), folder.join("notes (3).md")).unwrap();
    lib.publish_reserved("id", "project", "project/notes.md".into(), b"generated", &reserved).unwrap();
    let expected = if cfg!(unix) { "notes (4).md" } else { "notes (3).md" };
    assert_eq!(fs::read(folder.join(expected)).unwrap(), b"generated");
    assert!(!root.join("outside").exists());
    assert!(folder.join("notes.md").is_dir());
    assert!(!folder.join("notes (2).md").exists());
}

#[test]
fn missing_documents_keep_their_names_across_case_and_unicode_aliases() {
    for (first, other, numbered) in
        [("Notes", "notes", "notes (2)"), ("Café", "Cafe\u{301}", "Cafe\u{301} (2)")]
    {
        let temp = tempfile::tempdir().unwrap();
        let home = fs::canonicalize(temp.path()).unwrap();
        let data = home.join("data");
        let project = dir(&home, "project");
        let mut engine = engine(&data, &home);
        engine.store.finish_first_run(1).unwrap();
        ensure_default(&data).unwrap();
        add(&mut engine.store, &[("a", &project), ("b", &project)]);
        let ids = engine.reader().markdown_sessions().unwrap();
        // Rename the first conversation processed while the other file is missing.
        let rename = |engine: &mut crate::Engine, index: usize, title: &str| {
            engine
                .store
                .archive_session_titles(
                    "claude-code",
                    &[SourceSessionTitle { session_id: ids[index].session_id.clone(), text: title.into() }],
                )
                .unwrap();
            engine.sync().unwrap();
        };
        let find = |i: usize| target(&data, None, Some("claude-code"), Some(&ids[i].session_id)).unwrap();
        rename(&mut engine, 1, first);
        let original = find(1);
        let contents = fs::read(&original).unwrap();
        fs::remove_file(&original).unwrap();
        rename(&mut engine, 0, other);
        assert_eq!(find(1), original);
        assert_eq!(fs::read(original).unwrap(), contents);
        assert!(find(0).to_string_lossy().ends_with(&format!(" {numbered}.md")));
        assert!(fs::read_to_string(find(0)).unwrap().contains(&format!("# {other}\n")));
        assert_eq!(engine.reconcile_markdown().unwrap(), 0);
    }
}
