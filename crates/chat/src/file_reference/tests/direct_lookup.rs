use super::*;

#[test]
fn replaced_parent_direct_paths_keep_absolute_and_parent_traversal_out_of_suffix_search() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    std::fs::create_dir(cwd.join("old")).unwrap();
    std::fs::write(cwd.join("old/Button.tsx"), "PREVIOUS_FILE").unwrap();
    std::fs::remove_file(cwd.join("old/Button.tsx")).unwrap();
    std::fs::remove_dir(cwd.join("old")).unwrap();
    std::fs::write(cwd.join("old"), "REPLACED_PARENT").unwrap();
    std::fs::create_dir(cwd.join("current")).unwrap();
    std::fs::write(cwd.join("current/Button.tsx"), "UNRELATED_BUTTON").unwrap();
    std::fs::write(cwd.join("current/a.ts"), "MUST_NOT_GUESS_THIS_SUFFIX").unwrap();
    let separator = std::path::MAIN_SEPARATOR;
    let absolute_old = format!("{}{separator}old{separator}Button.tsx:1", cwd.display());
    let absolute_parent = format!("{}{separator}old{separator}..{separator}a.ts:1", cwd.display());
    let targets = ["old/Button.tsx:1", &absolute_old, "old/../a.ts:1", &absolute_parent];
    let actual: Vec<_> = targets
        .into_iter()
        .map(|target| {
            preview(&chats, writer.reader(), &scope(&cwd), "reply", target, || {
                Ok(history(&cwd, &format!("`{target}`")))
            })
            .map(|preview| preview.text)
            .map_err(|error| match error {
                ChatError::FileReference(issue) => issue,
                error => panic!("unexpected error: {error:?}"),
            })
        })
        .collect();
    assert_eq!(
        actual,
        vec![
            Err(ChatFileIssue::NotFoundInSearch),
            Err(ChatFileIssue::MissingFile),
            Err(ChatFileIssue::MissingFile),
            Err(ChatFileIssue::MissingFile),
        ]
    );
    drop(chats);
    drop(writer);
}

#[test]
fn a_denied_lookup_does_not_authorize_a_suffix_search() {
    let denied = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
    let detail = catch_domain::SystemText::of(&denied);
    assert_eq!(super::super::existence(Err(denied)), Err(ChatFileIssue::ReadFailed { detail }));
}

#[cfg(unix)]
#[test]
fn a_direct_loop_remains_an_io_failure_for_relative_and_absolute_targets() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    let looping = cwd.join("loop.ts");
    std::os::unix::fs::symlink(&looping, &looping).unwrap();
    let detail = catch_domain::SystemText::of(&looping.try_exists().unwrap_err());
    let absolute = format!("{}:1", looping.display());
    for target in ["loop.ts:1", &absolute] {
        assert_eq!(
            issue(preview(&chats, writer.reader(), &scope(&cwd), "reply", target, || {
                Ok(history(&cwd, &format!("`{target}`")))
            })),
            ChatFileIssue::ReadFailed { detail: detail.clone() }
        );
    }
    drop(chats);
    drop(writer);
}
