use super::*;

#[cfg(unix)]
#[test]
fn dot_dot_preserves_the_authored_symlink_target_and_requires_existing_segments() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    std::fs::create_dir_all(cwd.join("deep/child")).unwrap();
    symlink(cwd.join("deep/child"), cwd.join("link")).unwrap();
    std::fs::write(cwd.join("a.ts"), "WRONG_ROOT_FILE").unwrap();
    std::fs::write(cwd.join("deep/a.ts"), "CORRECT_AUTHORED_FILE").unwrap();
    let target = "link/../a.ts:1";
    let result = preview(&chats, writer.reader(), &scope(&cwd), "reply", target, || {
        Ok(history(&cwd, &format!("`{target}`")))
    })
    .unwrap();
    assert_eq!(result.text, "CORRECT_AUTHORED_FILE");
    let alias_cwd = cwd.join("link/..");
    assert_eq!(
        preview(&chats, writer.reader(), &scope(&alias_cwd), "reply", "a.ts:1", || {
            Ok(history(&alias_cwd, "`a.ts:1`"))
        })
        .unwrap()
        .text,
        "CORRECT_AUTHORED_FILE"
    );
    std::fs::write(cwd.join("deep/short.ts"), "OBSERVED_ACTUAL_FILE").unwrap();
    let mut observed = history(&cwd, "`short.ts:1`");
    observed.entries[0].paths.push("link/../short.ts".into());
    assert_eq!(
        preview(&chats, writer.reader(), &scope(&cwd), "reply", "short.ts:1", || Ok(observed)).unwrap().text,
        "OBSERVED_ACTUAL_FILE"
    );
    let target = "nonexistent/../a.ts:1";
    assert_eq!(
        issue(preview(&chats, writer.reader(), &scope(&cwd), "reply", target, || {
            Ok(history(&cwd, &format!("`{target}`")))
        })),
        ChatFileIssue::MissingFile
    );
    drop(chats);
    drop(writer);
}

#[test]
fn deleted_tracked_paths_do_not_make_a_current_file_reference_ambiguous() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    let git = |args: &[&str]| {
        let output = crate::files::git_without_user_config().arg("-C").arg(&cwd).args(args).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    };
    git(&["init"]);
    std::fs::create_dir(cwd.join("old")).unwrap();
    std::fs::write(cwd.join("old/same.ts"), "deleted").unwrap();
    git(&["add", "old/same.ts"]);
    std::fs::remove_file(cwd.join("old/same.ts")).unwrap();
    std::fs::create_dir(cwd.join("new")).unwrap();
    std::fs::write(cwd.join("new/same.ts"), "CURRENT_FILE").unwrap();
    let target = "same.ts:1";
    let result = preview(&chats, writer.reader(), &scope(&cwd), "reply", target, || {
        Ok(history(&cwd, &format!("`{target}`")))
    })
    .unwrap();
    assert_eq!(result.text, "CURRENT_FILE");
    std::fs::create_dir(cwd.join("old/same.ts")).unwrap();
    assert_eq!(
        preview(&chats, writer.reader(), &scope(&cwd), "reply", target, || {
            Ok(history(&cwd, &format!("`{target}`")))
        })
        .unwrap()
        .text,
        "CURRENT_FILE"
    );
    assert_eq!(result.path, cwd.join("new/same.ts").canonicalize().unwrap().to_string_lossy());
    drop(chats);
    drop(writer);
}

#[cfg(windows)]
#[test]
fn ordinary_and_verbatim_local_drive_references_preview_the_same_actual_file() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    std::fs::write(cwd.join("a.ts"), "CURRENT_LOCAL_FILE").unwrap();
    let verbatim_cwd = cwd.canonicalize().unwrap();
    let ordinary_cwd =
        std::path::PathBuf::from(verbatim_cwd.to_str().unwrap().strip_prefix(r"\\?\").unwrap());
    let verbatim_file = verbatim_cwd.join("a.ts");
    let ordinary_file = ordinary_cwd.join("a.ts");
    for (directory, file) in [(&ordinary_cwd, &verbatim_file), (&verbatim_cwd, &ordinary_file)] {
        let target = format!("{}:1", file.display());
        let result = preview(&chats, writer.reader(), &scope(directory), "reply", &target, || {
            Ok(history(directory, &format!("`{target}`")))
        })
        .unwrap();
        assert_eq!(result.text, "CURRENT_LOCAL_FILE");
        assert_eq!(result.path, verbatim_file.to_string_lossy());
    }
    let mut drive_case = ordinary_file.to_str().unwrap().to_owned();
    drive_case.replace_range(..1, &drive_case[..1].to_ascii_lowercase());
    let target = format!("{drive_case}:1");
    assert_eq!(
        preview(&chats, writer.reader(), &scope(&ordinary_cwd), "reply", &target, || {
            Ok(history(&ordinary_cwd, &format!("`{target}`")))
        })
        .unwrap()
        .text,
        "CURRENT_LOCAL_FILE"
    );
    drop(chats);
    drop(writer);
}

#[cfg(windows)]
#[test]
fn verbatim_working_directory_preserves_relative_dot_dot_and_native_lookup_semantics() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    std::fs::write(cwd.join("a.ts"), "NATIVE_FILE").unwrap();
    let verbatim = cwd.canonicalize().unwrap();
    let relative = std::path::Path::new(r"missing\..\a.ts");
    let mut raw = verbatim.as_os_str().to_os_string();
    raw.push(r"\missing\..\a.ts");
    // This exact spelling assertion guards Rust's verbatim PathBuf::push normalization even if
    // the filesystem gives two different spellings equivalent native lookup behavior.
    assert_eq!(super::super::join_relative(&verbatim, relative).unwrap().as_os_str(), raw.as_os_str());
    let forward = std::path::Path::new("missing/../a.ts");
    assert_eq!(super::super::join_relative(&verbatim, forward).unwrap().as_os_str(), raw.as_os_str());
    let target = "missing/../a.ts:1";
    let result = preview(&chats, writer.reader(), &scope(&verbatim), "reply", target, || {
        Ok(history(&verbatim, &format!("`{target}`")))
    });
    match std::fs::read_to_string(std::path::Path::new(&raw)) {
        Ok(native) => assert_eq!(result.unwrap().text, native),
        Err(_) => {
            assert!(result.is_err(), "a different existing file must not replace the raw native target")
        }
    }
    let mut trailing = verbatim.as_os_str().to_os_string();
    trailing.push(r"\");
    let directory = std::path::PathBuf::from(trailing);
    assert_eq!(super::super::join_relative(&directory, relative).unwrap().as_os_str(), raw.as_os_str());
    assert_eq!(
        preview(&chats, writer.reader(), &scope(&directory), "reply", "a.ts:1", || {
            Ok(history(&directory, "`a.ts:1`"))
        })
        .unwrap()
        .text,
        "NATIVE_FILE"
    );
    drop(chats);
    drop(writer);
}

#[test]
fn stale_observed_paths_do_not_hide_or_ambiguate_a_current_matching_file() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    std::fs::create_dir(cwd.join("new")).unwrap();
    std::fs::write(cwd.join("new/Button.tsx"), "CURRENT_OBSERVED_FILE").unwrap();
    let target = "Button.tsx:1";
    let cases =
        [vec!["old/Button.tsx"], vec!["old/Button.tsx", "new/Button.tsx"], vec!["directory/Button.tsx"]];
    std::fs::create_dir_all(cwd.join("directory/Button.tsx")).unwrap();
    let actual: Vec<_> = cases
        .into_iter()
        .map(|paths| {
            let mut source = history(&cwd, "`Button.tsx:1`");
            source.entries[0].paths = paths.into_iter().map(str::to_owned).collect();
            preview(&chats, writer.reader(), &scope(&cwd), "reply", target, || Ok(source))
                .map(|preview| preview.text)
                .map_err(|error| error.to_string())
        })
        .collect();
    assert_eq!(actual, vec![Ok("CURRENT_OBSERVED_FILE".into()); 3]);
    drop(chats);
    drop(writer);
}

#[test]
fn omitted_git_candidates_are_not_reported_as_confirmed_missing_files() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    let output = crate::files::git_without_user_config().arg("-C").arg(&cwd).arg("init").output().unwrap();
    assert!(output.status.success());
    std::fs::write(cwd.join(".gitignore"), "dist/\n").unwrap();
    std::fs::create_dir(cwd.join("dist")).unwrap();
    std::fs::write(cwd.join("dist/report.txt"), "EXISTING_IGNORED_FILE").unwrap();
    let shortened = issue(preview(&chats, writer.reader(), &scope(&cwd), "reply", "report.txt:1", || {
        Ok(history(&cwd, "`report.txt:1`"))
    }));
    let direct = preview(&chats, writer.reader(), &scope(&cwd), "reply", "dist/report.txt:1", || {
        Ok(history(&cwd, "`dist/report.txt:1`"))
    })
    .unwrap();
    let missing_target = format!("{}:1", cwd.join("missing.txt").display());
    let missing = issue(preview(&chats, writer.reader(), &scope(&cwd), "reply", &missing_target, || {
        Ok(history(&cwd, &format!("`{missing_target}`")))
    }));
    assert_eq!(direct.text, "EXISTING_IGNORED_FILE");
    assert_eq!(missing, ChatFileIssue::MissingFile);
    assert_eq!(serde_json::to_value(shortened).unwrap(), serde_json::json!({"code":"not_found_in_search"}));
    drop(chats);
    drop(writer);
}

#[test]
fn windows_separator_mapping_preserves_dot_components_and_non_text_native_units() {
    let units = [
        u16::from(b'.'),
        u16::from(b'/'),
        u16::from(b'.'),
        u16::from(b'.'),
        u16::from(b'/'),
        0xD800,
        u16::from(b'\\'),
        0xDC00,
    ];
    assert_eq!(
        units.map(super::super::windows_separator),
        [
            u16::from(b'.'),
            u16::from(b'\\'),
            u16::from(b'.'),
            u16::from(b'.'),
            u16::from(b'\\'),
            0xD800,
            u16::from(b'\\'),
            0xDC00
        ]
    );
}

#[cfg(windows)]
#[test]
fn verbatim_working_directory_accepts_relative_forward_slashes_and_short_references() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    for folder in ["src", r"src\features", r"other\features", r"generated\deep"] {
        std::fs::create_dir_all(cwd.join(folder)).unwrap();
    }
    for (path, text) in [
        (r"src\view.tsx", "direct\nline two\nline three\n"),
        (r"src\features\view.tsx", "observed\nline two\nline three\n"),
        (r"other\features\view.tsx", "other\nline two\nline three\n"),
        (r"generated\deep\search.ts", "discovered\nline two\nline three\n"),
    ] {
        std::fs::write(cwd.join(path), text).unwrap();
    }
    let verbatim = cwd.canonicalize().unwrap();
    let ordinary = std::path::PathBuf::from(verbatim.to_str().unwrap().strip_prefix(r"\\?\").unwrap());
    let target = "src/view.tsx:3";
    for directory in [&ordinary, &verbatim] {
        let direct = preview(&chats, writer.reader(), &scope(directory), "reply", target, || {
            Ok(history(directory, &format!("`{target}`")))
        })
        .unwrap();
        assert!(direct.text.starts_with("direct\n"));
        assert_eq!(direct.location, ChatFileLocation::Visible);
        assert_eq!(direct.requested.path, "src/view.tsx");
        assert_eq!(direct.requested.line, Some(3));
    }
    let target = "features/view.tsx:3";
    let mut source = history(&verbatim, &format!("`{target}`"));
    source.entries[0].paths.push("src/features/view.tsx".into());
    assert!(
        preview(&chats, writer.reader(), &scope(&verbatim), "reply", target, || Ok(source))
            .unwrap()
            .text
            .starts_with("observed\n")
    );
    let output = crate::files::git_without_user_config().arg("-C").arg(&cwd).arg("init").output().unwrap();
    assert!(output.status.success());
    let target = "search.ts:3";
    assert!(
        preview(&chats, writer.reader(), &scope(&verbatim), "reply", target, || {
            Ok(history(&verbatim, &format!("`{target}`")))
        })
        .unwrap()
        .text
        .starts_with("discovered\n")
    );
    drop(chats);
    drop(writer);
}

#[cfg(unix)]
#[test]
fn unix_backslashes_remain_literal_filename_characters() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    std::fs::write(cwd.join(r"src\view.tsx"), "LITERAL_BACKSLASH_FILE").unwrap();
    std::fs::create_dir(cwd.join("src")).unwrap();
    std::fs::write(cwd.join("src/view.tsx"), "DIFFERENT_SLASH_FILE").unwrap();
    let target = r"src\view.tsx:1";
    assert_eq!(
        preview(&chats, writer.reader(), &scope(&cwd), "reply", target, || {
            Ok(history(&cwd, &format!("`{target}`")))
        })
        .unwrap()
        .text,
        "LITERAL_BACKSLASH_FILE"
    );
    drop(chats);
    drop(writer);
}

#[test]
fn a_replaced_parent_file_does_not_block_discovery_of_a_current_matching_file() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    std::fs::create_dir(cwd.join("old")).unwrap();
    std::fs::write(cwd.join("old/Button.tsx"), "PREVIOUSLY_OBSERVED_FILE").unwrap();
    std::fs::remove_file(cwd.join("old/Button.tsx")).unwrap();
    std::fs::remove_dir(cwd.join("old")).unwrap();
    std::fs::write(cwd.join("old"), "DIRECTORY_REPLACED_BY_FILE").unwrap();
    std::fs::create_dir(cwd.join("new")).unwrap();
    std::fs::write(cwd.join("new/Button.tsx"), "CURRENT_AFTER_PARENT_REPLACEMENT").unwrap();
    let candidates = vec!["old/Button.tsx"];
    #[cfg(unix)]
    let candidates = {
        let mut candidates = candidates;
        std::fs::create_dir(cwd.join("alias")).unwrap();
        std::os::unix::fs::symlink(cwd.join("old/Button.tsx"), cwd.join("alias/Button.tsx")).unwrap();
        candidates.push("alias/Button.tsx");
        candidates
    };
    let count = candidates.len();
    let actual: Vec<_> = candidates
        .into_iter()
        .map(|path| {
            let mut source = history(&cwd, "`Button.tsx:1`");
            source.entries[0].paths.push(path.into());
            preview(&chats, writer.reader(), &scope(&cwd), "reply", "Button.tsx:1", || Ok(source))
                .map(|preview| preview.text)
                .map_err(|error| error.to_string())
        })
        .collect();
    assert_eq!(actual, vec![Ok("CURRENT_AFTER_PARENT_REPLACEMENT".into()); count]);
    drop(chats);
    drop(writer);
}

#[cfg(unix)]
#[test]
fn a_looping_file_candidate_remains_an_io_failure_before_unique_selection() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    std::fs::create_dir(cwd.join("alias")).unwrap();
    std::fs::create_dir(cwd.join("new")).unwrap();
    std::fs::write(cwd.join("new/Button.tsx"), "MUST_NOT_HIDE_UNKNOWN_CANDIDATE").unwrap();
    let looping = cwd.join("alias/Button.tsx");
    std::os::unix::fs::symlink(&looping, &looping).unwrap();
    let failure = catch_domain::SystemText::of(&std::fs::metadata(&looping).unwrap_err());
    for observed in [true, false] {
        let mut source = history(&cwd, "`Button.tsx:1`");
        if observed {
            source.entries[0].paths.push("alias/Button.tsx".into());
        }
        assert_eq!(
            issue(preview(&chats, writer.reader(), &scope(&cwd), "reply", "Button.tsx:1", || Ok(source))),
            ChatFileIssue::ReadFailed { detail: failure.clone() }
        );
    }
    drop(chats);
    drop(writer);
}

#[test]
fn observed_candidates_keep_the_existing_budget_even_when_files_exist() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    std::fs::create_dir(cwd.join("src")).unwrap();
    std::fs::write(cwd.join("src/Button.tsx"), "CURRENT_BUT_SEARCH_INCOMPLETE").unwrap();
    let mut source = history(&cwd, "`Button.tsx:1`");
    source.entries[0].paths = vec!["src/Button.tsx".into(); 8193];
    assert_eq!(
        issue(preview(&chats, writer.reader(), &scope(&cwd), "reply", "Button.tsx:1", || Ok(source))),
        ChatFileIssue::SearchLimit
    );
    drop(chats);
    drop(writer);
}
