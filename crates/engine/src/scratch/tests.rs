use std::path::Path;

use catch_domain::{Event, PENDING_PROJECT_ID, ParsedRecord};

use super::*;
use crate::project::observe;
use crate::test_support::{add, add_records, at, host, project_of, touch};

pub(super) fn record(
    id: &str,
    cwd: &Path,
    repository_url: Option<&str>,
    forked_from: Option<&str>,
) -> ParsedRecord {
    ParsedRecord {
        session_id: Some(id.into()),
        at: Some(1_000),
        cwd: Some(cwd.to_string_lossy().into_owned()),
        repository_url: repository_url.map(str::to_owned),
        forked_from: forked_from.map(str::to_owned),
        events: vec![Event::Prompt { text: "a prompt".into() }],
        ..Default::default()
    }
}

pub(super) fn repository(path: &Path, origin: &str) {
    std::fs::create_dir_all(path.join(".git")).unwrap();
    std::fs::write(path.join(".git/config"), format!("[remote \"origin\"]\n\turl = {origin}\n")).unwrap();
}

#[test]
fn vanished_temporary_conversations_follow_their_fork_or_repository_or_stay_unclassified() {
    let home = tempfile::tempdir().unwrap();
    let mut host = host(home.path());
    let temp = home.path().join("T");
    host.vars.insert("TMPDIR".into(), temp.as_os_str().to_owned());
    let app = home.path().join("code/app");
    repository(&app, "git@github.com:org/app.git");
    let profile = home.path().join("profile");
    let mut engine = crate::Engine::new(catch_store::Writer::open(&profile).unwrap(), Vec::new(), host);
    add(&mut engine.store, &[("parent", &app), ("deleted", &home.path().join("deleted-worktree"))]);
    add_records(
        &mut engine.store,
        "cloned",
        &[record("cloned", &temp.join("run-1"), Some("https://GitHub.com/org/app"), None)],
    );
    add_records(&mut engine.store, "forked", &[record("forked", &temp.join("run-2"), None, Some("parent"))]);
    add_records(
        &mut engine.store,
        "other",
        &[record("other", &temp.join("run-3"), Some("git@github.com:org/other.git"), None)],
    );
    engine.sync().unwrap();
    let app = app.to_string_lossy().into_owned();
    assert_eq!(project_of(&engine, "parent"), app);
    assert_eq!(project_of(&engine, "cloned"), app, "the recorded repository is a known project");
    assert_eq!(project_of(&engine, "forked"), app, "a fork goes where its parent is");
    assert_eq!(project_of(&engine, "other"), "", "an unknown repository leaves it unclassified");
    assert_eq!(
        project_of(&engine, "deleted"),
        PENDING_PROJECT_ID,
        "a deleted directory elsewhere stays pending"
    );
}

#[test]
fn empty_directories_anywhere_are_placed_from_what_the_agent_recorded_until_they_hold_a_project() {
    let home = tempfile::tempdir().unwrap();
    let app = home.path().join("code/app");
    repository(&app, "git@github.com:org/app.git");
    // A tool's own run folders in the home directory, left empty after each run.
    let runs = home.path().join(".tool/runs");
    for run in ["1", "2", "3"] {
        std::fs::create_dir_all(runs.join(run)).unwrap();
    }
    let mut engine = crate::Engine::new(
        catch_store::Writer::open(&home.path().join("profile")).unwrap(),
        Vec::new(),
        host(home.path()),
    );
    add(&mut engine.store, &[("parent", &app)]);
    add_records(
        &mut engine.store,
        "cloned",
        &[record("cloned", &runs.join("1"), Some("https://github.com/org/app"), None)],
    );
    add_records(&mut engine.store, "forked", &[record("forked", &runs.join("2"), None, Some("parent"))]);
    add_records(&mut engine.store, "alone", &[record("alone", &runs.join("3"), None, None)]);
    engine.sync().unwrap();
    let app = app.to_string_lossy().into_owned();
    assert_eq!(project_of(&engine, "cloned"), app, "the recorded repository is a known project");
    assert_eq!(project_of(&engine, "forked"), app, "a fork goes where its parent is");
    assert_eq!(project_of(&engine, "alone"), "", "no later read can confirm a project in an empty folder");
    touch(&runs.join("3/Cargo.toml"), "");
    engine.sync().unwrap();
    assert_eq!(
        project_of(&engine, "alone"),
        runs.join("3").to_string_lossy(),
        "a folder that comes to hold a project is read again and confirmed"
    );
}

#[test]
fn a_fork_of_a_stranded_fork_follows_the_chain_whatever_the_order() {
    let home = tempfile::tempdir().unwrap();
    let mut host = host(home.path());
    let temp = home.path().join("T");
    host.vars.insert("TMPDIR".into(), temp.as_os_str().to_owned());
    let app = home.path().join("app");
    repository(&app, "git@github.com:org/app.git");
    let mut engine = crate::Engine::new(
        catch_store::Writer::open(&home.path().join("profile")).unwrap(),
        Vec::new(),
        host,
    );
    add_records(
        &mut engine.store,
        "grandchild",
        &[record("grandchild", &temp.join("c"), None, Some("child"))],
    );
    add_records(&mut engine.store, "loop-a", &[record("loop-a", &temp.join("x"), None, Some("loop-b"))]);
    add_records(&mut engine.store, "loop-b", &[record("loop-b", &temp.join("y"), None, Some("loop-a"))]);
    add_records(&mut engine.store, "child", &[record("child", &temp.join("b"), None, Some("root"))]);
    add(&mut engine.store, &[("root", &app)]);
    engine.sync().unwrap();
    let app = app.to_string_lossy().into_owned();
    assert_eq!(project_of(&engine, "child"), app);
    assert_eq!(project_of(&engine, "grandchild"), app);
    assert_eq!(project_of(&engine, "loop-a"), "");
    assert_eq!(project_of(&engine, "loop-b"), "");
}

#[cfg(unix)]
#[cfg(unix)]
#[cfg(unix)]
#[test]
fn a_config_that_is_not_utf8_still_gives_its_origin() {
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    let app = home.path().join("app");
    std::fs::create_dir_all(app.join(".git")).unwrap();
    // A path an older tool wrote in GBK, then the origin as ASCII.
    let mut config = b"[core]\n\tworktree = /home/\xc4\xe3\xba\xc3\n".to_vec();
    config.extend_from_slice(b"[remote \"origin\"]\n\turl = git@github.com:org/app.git\n");
    std::fs::write(app.join(".git/config"), config).unwrap();
    let seen = observe(&app, &host, &[]);
    assert_eq!(seen.levels[0].remote.as_deref(), Some("git@github.com:org/app.git"));
    assert_eq!(seen.levels[0].remote_unread, None);
}

#[test]
fn a_remote_two_projects_share_places_nothing() {
    let home = tempfile::tempdir().unwrap();
    let mut host = host(home.path());
    let temp = home.path().join("T");
    host.vars.insert("TMPDIR".into(), temp.as_os_str().to_owned());
    let (first, second) = (home.path().join("app"), home.path().join("app-copy"));
    repository(&first, "git@github.com:org/app.git");
    repository(&second, "https://github.com/org/app.git");
    let mut engine = crate::Engine::new(
        catch_store::Writer::open(&home.path().join("profile")).unwrap(),
        Vec::new(),
        host,
    );
    add(&mut engine.store, &[("first", &first), ("second", &second)]);
    add_records(
        &mut engine.store,
        "cloned",
        &[record("cloned", &temp.join("run"), Some("git@github.com:org/app.git"), None)],
    );
    engine.sync().unwrap();
    assert_eq!(project_of(&engine, "cloned"), "");
    let (first, second) = (first.to_string_lossy().into_owned(), second.to_string_lossy().into_owned());
    engine.edit(|edit| edit.merge_project(&second, &first)).unwrap();
    engine.sync().unwrap();
    assert_eq!(project_of(&engine, "cloned"), first, "two roots the user merged are one project");
}

#[test]
fn remote_keys_match_ssh_and_https_spellings_of_one_repository() {
    let key = Some("github.com/org/app".to_owned());
    for url in [
        "git@github.com:org/app.git",
        "https://GitHub.com/org/app",
        "https://user:token@github.com/org/app.git/",
        "ssh://git@github.com:22/org/app.git",
    ] {
        assert_eq!(remote_key(url), key, "{url}");
    }
    assert_ne!(remote_key("git@github.com:org/App.git"), key, "paths keep their case");
    assert_ne!(remote_key("git@github.com:org/app-other.git"), key);
    for local in
        ["/srv/git/app.git", "file:///srv/git/app.git", "file://server/share/app", r"C:\repos\app", ""]
    {
        assert_eq!(remote_key(local), None, "{local}");
    }
}

#[test]
fn observing_a_repository_records_its_origin() {
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    let repo = at(home.path(), &["code", "app"]);
    let config = "[core]\n\tbare = false\n[remote \"upstream\"]\n\turl = git@github.com:up/app.git\n[Remote \"origin\"] # where it came from\n\turl = git@github.com:org/app.git ; pushed here\n";
    touch(&at(&repo, &[".git", "config"]), config);
    let cwd = at(&repo, &["src"]);
    std::fs::create_dir_all(&cwd).unwrap();
    let seen = observe(&cwd, &host, &[]);
    assert_eq!(
        observed_remote(&seen, &host, &[]),
        Some(("github.com/org/app".into(), repo.to_string_lossy().into_owned()))
    );

    let worktree = at(home.path(), &["code", "app-feature"]);
    let git_dir = at(&repo, &[".git", "worktrees", "feature"]);
    touch(&git_dir.join("commondir"), "../..\n");
    touch(&worktree.join(".git"), &format!("gitdir: {}\n", git_dir.display()));
    let seen = observe(&worktree, &host, &[]);
    assert_eq!(
        seen.levels[0].remote.as_deref(),
        Some("git@github.com:org/app.git"),
        "a worktree shares its repository's config"
    );

    touch(
        &at(&repo, &[".git", "config"]),
        "[remote \"origin\"]\n\turl = https://bot:secret@github.com/org/app.git\n",
    );
    let seen = observe(&repo, &host, &[]);
    assert_eq!(
        seen.levels[0].remote.as_deref(),
        Some("https://github.com/org/app.git"),
        "credentials are not kept"
    );
}

#[cfg(unix)]
#[test]
fn a_config_linked_into_a_protected_folder_is_not_read() {
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    let target = at(home.path(), &["Desktop", "config"]);
    touch(&target, "[remote \"origin\"]\n\turl = git@github.com:org/app.git\n");
    let repo = at(home.path(), &["code", "app"]);
    std::fs::create_dir_all(repo.join(".git")).unwrap();
    std::os::unix::fs::symlink(&target, repo.join(".git").join("config")).unwrap();
    let refused = |path: &Path| !path.starts_with(home.path().join("Desktop"));
    let seen = crate::project::observe_with(&repo, &host, &[], &refused);
    assert_eq!(seen.status, ObservationStatus::Resolved, "the remote is optional for the identity");
    assert_eq!(seen.levels[0].remote, None);
}

#[test]
fn only_vanished_temporary_directories_are_scratch() {
    let home = tempfile::tempdir().unwrap();
    let temp = at(home.path(), &["AppData", "Temp"]);
    let mut host = host(home.path());
    host.vars.insert("TEMP".into(), temp.as_os_str().to_owned());
    let gone = |cwd: &Path| observe(cwd, &host, &[]);
    assert!(scratch(&gone(&at(&temp, &["run-1"])), &host), "the environment names its temporary folder");
    let empty = at(&temp, &["run-2"]);
    std::fs::create_dir_all(&empty).unwrap();
    assert!(scratch(&gone(&empty), &host), "an empty temporary directory proves nothing either");
    assert!(
        !scratch(&gone(&at(home.path(), &["deleted-worktree"])), &host),
        "elsewhere in the home directory"
    );
    let kept = at(&temp, &["run-3"]);
    touch(&kept.join("Cargo.toml"), "");
    assert!(!scratch(&gone(&kept), &host), "a temporary directory still there is read as usual");
}
