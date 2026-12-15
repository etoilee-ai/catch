use super::*;

fn preview_with_home(storage: &Path, cwd: &Path, home: &Path, target: &str) -> Result<String, ChatFileIssue> {
    let mut writer = catch_store::Writer::open(storage).unwrap();
    crate::test_support::add(&mut writer, "session", cwd);
    let chats = Chats::new(HostEnv { home: home.into(), ..Default::default() }, storage.into(), || {});
    let result = preview(&chats, writer.reader(), &scope(cwd), "reply", target, || {
        Ok(history(cwd, &format!("`{target}`")))
    })
    .map(|preview| preview.text)
    .map_err(|error| match error {
        ChatError::FileReference(issue) => issue,
        error => panic!("unexpected non-reference error: {error:?}"),
    });
    drop(chats);
    drop(writer);
    result
}

fn fake_home(dir: &Path) -> (std::path::PathBuf, std::path::PathBuf) {
    let users = dir.join("users");
    let home = users.join("me");
    std::fs::create_dir_all(home.join(".aws")).unwrap();
    std::fs::write(home.join(".aws/credentials"), "DUMMY_CREDENTIAL_SENTINEL").unwrap();
    // A preview read would fail as NonText. OutsideScope therefore proves the root guard runs
    // before content reading, rather than discarding a successfully loaded preview afterward.
    std::fs::write(home.join(".aws/before-read.bin"), b"\xffDUMMY_NOT_TEXT").unwrap();
    (users, home)
}

#[test]
fn home_ancestor_self_and_root_are_rejected_before_reading_content() {
    let dir = tempfile::tempdir().unwrap();
    let (users, home) = fake_home(dir.path());
    let root = users.ancestors().last().unwrap();
    let targets = [
        (users.as_path(), "me/.aws/credentials:1".into()),
        (users.as_path(), "me/.aws/before-read.bin:1".into()),
        (home.as_path(), ".aws/credentials:1".into()),
        (home.as_path(), ".aws/before-read.bin:1".into()),
        (root, format!("{}:1", home.join(".aws/before-read.bin").display())),
    ];
    let actual: Vec<_> = targets
        .into_iter()
        .enumerate()
        .map(|(index, (cwd, target))| {
            preview_with_home(&dir.path().join(format!("data-{index}")), cwd, &home, &target)
        })
        .collect();
    assert_eq!(actual, vec![Err(ChatFileIssue::OutsideScope); 5]);
}

#[test]
fn a_project_below_home_and_a_similar_component_prefix_remain_allowed() {
    let dir = tempfile::tempdir().unwrap();
    let (users, home) = fake_home(dir.path());
    for (index, cwd) in [home.join("project"), users.join("m")].into_iter().enumerate() {
        std::fs::create_dir(&cwd).unwrap();
        std::fs::write(cwd.join("view.ts"), "PROJECT_FILE").unwrap();
        assert_eq!(
            preview_with_home(&dir.path().join(format!("data-{index}")), &cwd, &home, "view.ts:1"),
            Ok("PROJECT_FILE".into())
        );
    }
}

#[cfg(unix)]
#[test]
fn canonical_home_and_cwd_aliases_keep_the_ancestor_guard() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let (users, home) = fake_home(dir.path());
    let users_alias = dir.path().join("users-alias");
    let home_alias = dir.path().join("home-alias");
    symlink(&users, &users_alias).unwrap();
    symlink(&home, &home_alias).unwrap();
    for (index, (cwd, configured_home, target)) in [
        (users_alias.as_path(), home.as_path(), "me/.aws/before-read.bin:1"),
        (users.as_path(), home_alias.as_path(), "me/.aws/before-read.bin:1"),
        (home_alias.as_path(), home.as_path(), ".aws/before-read.bin:1"),
    ]
    .into_iter()
    .enumerate()
    {
        assert_eq!(
            preview_with_home(&dir.path().join(format!("data-{index}")), cwd, configured_home, target),
            Err(ChatFileIssue::OutsideScope)
        );
    }
}
