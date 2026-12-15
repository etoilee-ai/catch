//! Reading the remotes of repositories confirmed without one (ADR-0001 §7).

use catch_domain::ObservationStatus;

use super::tests::{record, repository};
use crate::project::observe;
use crate::test_support::{add, add_records, at, host, project_of, touch};

#[test]
fn a_confirmed_repository_learns_its_remote_without_changing_its_identity() {
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    let app = home.path().join("app");
    repository(&app, "git@github.com:org/app.git");
    let cwd = app.join("tools");
    std::fs::create_dir_all(&cwd).unwrap();
    let mut engine = crate::Engine::new(
        catch_store::Writer::open(&home.path().join("profile")).unwrap(),
        Vec::new(),
        host.clone(),
    );
    add(&mut engine.store, &[("tools", &cwd)]);
    let mut legacy = observe(&cwd, &host, &[]);
    legacy.levels.iter_mut().for_each(|level| level.remote = None);
    engine.store.put_observation(&legacy, 1).unwrap();
    assert_eq!(engine.reader().remote_pending().unwrap(), [cwd.to_string_lossy().into_owned()]);
    // The subdirectory became a repository of its own since it was confirmed.
    repository(&cwd, "git@github.com:org/tools.git");
    engine.sync().unwrap();
    let seen = engine.reader().observation(&cwd.to_string_lossy()).unwrap().unwrap();
    let mut expected = legacy;
    expected.levels[1].remote = Some("git@github.com:org/app.git".into());
    assert_eq!(seen, expected, "only the remote of the confirmed repository is added");
    assert_eq!(project_of(&engine, "tools"), app.to_string_lossy());
    assert!(engine.reader().remote_pending().unwrap().is_empty());
}

#[test]
fn a_remote_read_waits_for_a_refused_folder_and_ends_for_a_vanished_one() {
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    let (desktop, gone) = (at(home.path(), &["Desktop", "app"]), home.path().join("gone"));
    repository(&desktop, "git@github.com:org/app.git");
    repository(&gone, "git@github.com:org/gone.git");
    let mut engine = crate::Engine::new(
        catch_store::Writer::open(&home.path().join("profile")).unwrap(),
        Vec::new(),
        host.clone(),
    );
    for dir in [&desktop, &gone] {
        let mut legacy = observe(dir, &host, &[]);
        legacy.levels[0].remote = None;
        engine.store.put_observation(&legacy, 1).unwrap();
    }
    std::fs::remove_dir_all(&gone).unwrap();
    engine.sync().unwrap();
    // Catch was never let into the Desktop, so that read waits for the user.
    assert_eq!(engine.reader().remote_pending().unwrap(), [desktop.to_string_lossy().into_owned()]);
    let kept = engine.reader().observation(&desktop.to_string_lossy()).unwrap().unwrap();
    assert!(kept.levels[0].remote.is_none() && !kept.needs_recheck);
}

#[test]
fn a_remote_read_of_broken_metadata_ends_and_an_excluded_one_is_dropped() {
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    let (broken, excluded) = (home.path().join("broken"), home.path().join("excluded"));
    repository(&broken, "git@github.com:org/broken.git");
    repository(&excluded, "git@github.com:org/excluded.git");
    let mut engine = crate::Engine::new(
        catch_store::Writer::open(&home.path().join("profile")).unwrap(),
        Vec::new(),
        host.clone(),
    );
    add(&mut engine.store, &[("broken", &broken), ("excluded", &excluded)]);
    for dir in [&broken, &excluded] {
        let mut legacy = observe(dir, &host, &[]);
        legacy.levels[0].remote = None;
        engine.store.put_observation(&legacy, 1).unwrap();
    }
    engine.edit(|edit| edit.exclude_dir(&excluded)).unwrap();
    std::fs::remove_dir_all(broken.join(".git")).unwrap();
    std::fs::write(broken.join(".git"), "not a link to Git metadata\n").unwrap();
    let pending = |engine: &crate::Engine| engine.reader().remote_pending().unwrap();
    assert_eq!(pending(&engine), [broken.to_string_lossy().into_owned()], "exclusion drops what it purges");
    engine.sync().unwrap();
    assert!(pending(&engine).is_empty(), "broken Git metadata is not read again");
    assert_eq!(project_of(&engine, "broken"), broken.to_string_lossy());
}

#[test]
fn a_remote_learned_in_a_sync_places_a_stranded_conversation_in_the_same_sync() {
    let home = tempfile::tempdir().unwrap();
    let mut host = host(home.path());
    let temp = home.path().join("T");
    host.vars.insert("TMPDIR".into(), temp.as_os_str().to_owned());
    let app = home.path().join("app");
    repository(&app, "git@github.com:org/app.git");
    let mut engine = crate::Engine::new(
        catch_store::Writer::open(&home.path().join("profile")).unwrap(),
        Vec::new(),
        host.clone(),
    );
    add(&mut engine.store, &[("app", &app)]);
    let mut legacy = observe(&app, &host, &[]);
    legacy.levels[0].remote = None;
    engine.store.put_observation(&legacy, 1).unwrap();
    add_records(
        &mut engine.store,
        "cloned",
        &[record("cloned", &temp.join("run"), Some("git@github.com:org/app.git"), None)],
    );
    engine.sync().unwrap();
    assert_eq!(project_of(&engine, "cloned"), app.to_string_lossy());
}

#[test]
fn remote_reads_that_wait_for_access_take_turns_with_the_others() {
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    let mut engine = crate::Engine::new(
        catch_store::Writer::open(&home.path().join("profile")).unwrap(),
        Vec::new(),
        host.clone(),
    );
    // Worktrees outside the Desktop whose repositories are in it, which Catch may not read yet.
    for index in 0..8 {
        let main = at(home.path(), &["Desktop", &format!("main{index}")]);
        let git = main.join(".git/worktrees").join(index.to_string());
        touch(&git.join("commondir"), "../..\n");
        let work = at(home.path(), &["worktrees", &index.to_string()]);
        touch(&work.join(".git"), &format!("gitdir: {}\n", git.display()));
        let mut legacy = observe(&work, &host, &[]);
        legacy.status = ObservationStatus::Resolved;
        legacy.issue = None;
        legacy.levels = vec![catch_domain::DirLevel {
            dir: work.to_string_lossy().into_owned(),
            git: Some(catch_domain::GitEntry::Linked {
                common_dir: Some(main.join(".git").to_string_lossy().into_owned()),
            }),
            markers: Vec::new(),
            remote: None,
            remote_unread: None,
        }];
        engine.store.put_observation(&legacy, 1).unwrap();
    }
    // Listed after the others.
    let app = home.path().join("zz-app");
    repository(&app, "git@github.com:org/app.git");
    let mut legacy = observe(&app, &host, &[]);
    legacy.levels[0].remote = None;
    engine.store.put_observation(&legacy, 1).unwrap();
    engine.sync().unwrap();
    engine.sync().unwrap();
    let seen = engine.reader().observation(&app.to_string_lossy()).unwrap().unwrap();
    assert_eq!(seen.levels[0].remote.as_deref(), Some("git@github.com:org/app.git"));
    assert_eq!(engine.reader().remote_pending().unwrap().len(), 8, "the refused ones keep waiting");
}

#[cfg(unix)]
#[test]
#[cfg(unix)]
fn a_config_that_could_not_be_read_is_read_again_until_it_can() {
    use std::os::unix::fs::PermissionsExt;
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    let app = home.path().join("app");
    repository(&app, "git@github.com:org/app.git");
    let config = app.join(".git/config");
    let mut engine = crate::Engine::new(
        catch_store::Writer::open(&home.path().join("profile")).unwrap(),
        Vec::new(),
        host.clone(),
    );
    let mut legacy = observe(&app, &host, &[]);
    legacy.levels[0].remote = None;
    engine.store.put_observation(&legacy, 1).unwrap();
    std::fs::set_permissions(&config, std::fs::Permissions::from_mode(0o000)).unwrap();
    if std::fs::read(&config).is_ok() {
        return; // Running as a user no permission stops, as root.
    }
    engine.sync().unwrap();
    let kept = engine.reader().observation(&app.to_string_lossy()).unwrap().unwrap();
    assert_eq!((kept.levels[0].remote.as_deref(), kept.levels[0].remote_unread), (None, None));
    assert_eq!(
        engine.reader().remote_pending().unwrap().len(),
        1,
        "an unreadable config is not an absent remote"
    );
    std::fs::set_permissions(&config, std::fs::Permissions::from_mode(0o644)).unwrap();
    engine.sync().unwrap();
    let seen = engine.reader().observation(&app.to_string_lossy()).unwrap().unwrap();
    assert_eq!(seen.levels[0].remote.as_deref(), Some("git@github.com:org/app.git"));
    assert!(engine.reader().remote_pending().unwrap().is_empty());
}

#[test]
fn one_read_answers_for_every_working_directory_in_a_repository() {
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    let app = home.path().join("app");
    repository(&app, "git@github.com:org/app.git");
    let mut engine = crate::Engine::new(
        catch_store::Writer::open(&home.path().join("profile")).unwrap(),
        Vec::new(),
        host.clone(),
    );
    // More working directories than one sync reads, all in one repository.
    let cwds: Vec<_> = (0..12).map(|index| app.join(format!("part{index}"))).collect();
    for cwd in &cwds {
        std::fs::create_dir_all(cwd).unwrap();
        let mut legacy = observe(cwd, &host, &[]);
        legacy.levels.iter_mut().for_each(|level| level.remote = None);
        engine.store.put_observation(&legacy, 1).unwrap();
    }
    engine.sync().unwrap();
    assert!(engine.reader().remote_pending().unwrap().is_empty());
    for cwd in &cwds {
        let seen = engine.reader().observation(&cwd.to_string_lossy()).unwrap().unwrap();
        assert_eq!(seen.levels[1].remote.as_deref(), Some("git@github.com:org/app.git"));
    }
}

#[cfg(unix)]
#[test]
#[cfg(unix)]
fn a_config_in_a_folder_not_yet_allowed_waits_for_access_without_giving_up() {
    use catch_domain::ProtectedFolder;
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    let app = home.path().join("app");
    std::fs::create_dir_all(app.join(".git")).unwrap();
    let target = at(home.path(), &["Desktop", "config"]);
    touch(&target, "[remote \"origin\"]\n\turl = git@github.com:org/app.git\n");
    std::os::unix::fs::symlink(&target, app.join(".git/config")).unwrap();
    let mut engine = crate::Engine::new(
        catch_store::Writer::open(&home.path().join("profile")).unwrap(),
        Vec::new(),
        host.clone(),
    );
    let mut legacy = observe(&app, &host, &[]);
    legacy.levels[0].remote = None;
    engine.store.put_observation(&legacy, 1).unwrap();
    for _ in 0..4 {
        engine.sync().unwrap();
    }
    assert_eq!(engine.reader().remote_pending().unwrap().len(), 1, "a refusal is not a failure");
    engine.edit(|edit| edit.request_folder_access(ProtectedFolder::Desktop)).unwrap();
    engine.sync().unwrap();
    let seen = engine.reader().observation(&app.to_string_lossy()).unwrap().unwrap();
    assert_eq!(seen.levels[0].remote.as_deref(), Some("git@github.com:org/app.git"));
}

#[cfg(unix)]
#[test]
#[cfg(unix)]
fn a_working_directory_that_cannot_be_read_does_not_stop_its_repository() {
    use std::os::unix::fs::PermissionsExt;
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    let app = home.path().join("app");
    repository(&app, "git@github.com:org/app.git");
    let (first, second) = (app.join("a"), app.join("b"));
    let mut engine = crate::Engine::new(
        catch_store::Writer::open(&home.path().join("profile")).unwrap(),
        Vec::new(),
        host.clone(),
    );
    for cwd in [&first, &second] {
        std::fs::create_dir_all(cwd).unwrap();
        let mut legacy = observe(cwd, &host, &[]);
        legacy.levels.iter_mut().for_each(|level| level.remote = None);
        engine.store.put_observation(&legacy, 1).unwrap();
    }
    std::fs::set_permissions(&first, std::fs::Permissions::from_mode(0o000)).unwrap();
    if std::fs::read_dir(&first).is_ok() {
        return; // Running as a user no permission stops, as root.
    }
    for _ in 0..4 {
        engine.sync().unwrap();
    }
    std::fs::set_permissions(&first, std::fs::Permissions::from_mode(0o755)).unwrap();
    let seen = engine.reader().observation(&second.to_string_lossy()).unwrap().unwrap();
    assert_eq!(seen.levels[1].remote.as_deref(), Some("git@github.com:org/app.git"));
    assert!(engine.reader().remote_pending().unwrap().is_empty());
}

#[test]
fn a_repository_whose_worktrees_are_all_gone_still_gives_its_remote() {
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    let main = home.path().join("app");
    repository(&main, "git@github.com:org/app.git");
    let mut engine = crate::Engine::new(
        catch_store::Writer::open(&home.path().join("profile")).unwrap(),
        Vec::new(),
        host.clone(),
    );
    // The only conversations ran in worktrees, merged and deleted since.
    let worktrees: Vec<_> = (0..3).map(|index| home.path().join(format!("feature-{index}"))).collect();
    for (index, work) in worktrees.iter().enumerate() {
        let git = main.join(".git/worktrees").join(index.to_string());
        touch(&git.join("commondir"), "../..\n");
        touch(&work.join(".git"), &format!("gitdir: {}\n", git.display()));
        let mut legacy = observe(work, &host, &[]);
        legacy.levels[0].remote = None;
        engine.store.put_observation(&legacy, 1).unwrap();
        std::fs::remove_dir_all(work).unwrap();
    }
    engine.sync().unwrap();
    assert!(engine.reader().remote_pending().unwrap().is_empty());
    for work in &worktrees {
        let seen = engine.reader().observation(&work.to_string_lossy()).unwrap().unwrap();
        assert_eq!(seen.levels[0].remote.as_deref(), Some("git@github.com:org/app.git"));
    }
}

#[test]
fn a_repository_that_is_gone_ends_every_wait_for_it_at_once() {
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    let app = home.path().join("app");
    repository(&app, "git@github.com:org/app.git");
    let mut engine = crate::Engine::new(
        catch_store::Writer::open(&home.path().join("profile")).unwrap(),
        Vec::new(),
        host.clone(),
    );
    for index in 0..12 {
        let cwd = app.join(format!("part{index}"));
        std::fs::create_dir_all(&cwd).unwrap();
        let mut legacy = observe(&cwd, &host, &[]);
        legacy.levels.iter_mut().for_each(|level| level.remote = None);
        engine.store.put_observation(&legacy, 1).unwrap();
    }
    std::fs::remove_dir_all(&app).unwrap();
    engine.sync().unwrap();
    assert!(engine.reader().remote_pending().unwrap().is_empty());
}

#[test]
fn worktrees_of_a_bare_repository_read_its_config_even_when_all_are_gone() {
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    let bare = home.path().join("app.git");
    touch(
        &bare.join("config"),
        "[core]\n\tbare = true\n[remote \"origin\"]\n\turl = git@github.com:org/app.git\n",
    );
    let mut engine = crate::Engine::new(
        catch_store::Writer::open(&home.path().join("profile")).unwrap(),
        Vec::new(),
        host.clone(),
    );
    // Both worktrees are gone, and one path was reused for another repository since.
    let (gone, reused) = (home.path().join("a-feature"), home.path().join("b-feature"));
    for (index, work) in [&gone, &reused].into_iter().enumerate() {
        let git = bare.join("worktrees").join(index.to_string());
        touch(&git.join("commondir"), "../..\n");
        touch(&work.join(".git"), &format!("gitdir: {}\n", git.display()));
        let mut legacy = observe(work, &host, &[]);
        legacy.levels[0].remote = None;
        engine.store.put_observation(&legacy, 1).unwrap();
        std::fs::remove_dir_all(work).unwrap();
    }
    repository(&reused, "git@github.com:org/other.git");
    engine.sync().unwrap();
    for work in [&gone, &reused] {
        let seen = engine.reader().observation(&work.to_string_lossy()).unwrap().unwrap();
        assert_eq!(
            seen.levels[0].remote.as_deref(),
            Some("git@github.com:org/app.git"),
            "{}",
            work.display()
        );
    }
    assert!(engine.reader().remote_pending().unwrap().is_empty());
}
