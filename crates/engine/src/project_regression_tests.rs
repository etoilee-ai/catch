use super::*;

#[test]
fn unreadable_worktree_metadata_is_not_a_confirmed_independent_project() {
    let home = tempfile::tempdir().unwrap();
    let host = HostEnv { home: home.path().into(), vars: Default::default() };
    let work = home.path().join("work/app");
    std::fs::create_dir_all(&work).unwrap();
    std::fs::write(work.join(".git"), "gitdir: /absent/repository/.git/worktrees/app\n").unwrap();
    let seen = observe(&work, &host, &[]);
    assert_ne!(
        seen.status,
        ObservationStatus::Resolved,
        "incomplete Git metadata must be retried; ADR-0001 §7"
    );
    assert_ne!(
        resolve(&seen, &host, &[]),
        ProjectAssignment::Project { root: work.to_string_lossy().into_owned() }
    );
}

#[test]
fn indirect_protected_git_paths_wait_for_consent_and_regroup_on_access() {
    use crate::test_support::{add, engine};
    use catch_domain::{FolderAccessState, PENDING_PROJECT_ID, ProjectChange, ProtectedFolder};

    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let repository = home.path().join("Desktop").join("app");
    let mut works = Vec::new();
    for name in ["first", "second"] {
        let git = repository.join(".git/worktrees").join(name);
        std::fs::create_dir_all(&git).unwrap();
        std::fs::write(git.join("commondir"), "../..\n").unwrap();
        let work = home.path().join("worktrees").join(name).join("app");
        std::fs::create_dir_all(&work).unwrap();
        std::fs::write(work.join(".git"), format!("gitdir: {}\n", git.display())).unwrap();
        works.push(work);
    }
    let mut engine = engine(data.path(), home.path());
    add(&mut engine.store, &[("one", &works[0]), ("two", &works[1])]);
    engine.sync().unwrap();
    let projects = engine.reader().projects().unwrap();
    assert_eq!(
        (projects.len(), projects[0].id.as_str(), projects[0].session_count),
        (1, PENDING_PROJECT_ID, 2)
    );
    let access = crate::folders::folder_access(engine.reader(), &engine.host, &[]).unwrap();
    assert_eq!(
        (access[0].folder, access[0].state),
        (ProtectedFolder::Desktop, FolderAccessState::NotRequested)
    );
    let first = engine.reader().observation(&works[0].to_string_lossy()).unwrap().unwrap();
    assert_eq!(first.issue.unwrap().reason, GroupingReason::AccessRequired);
    // Decisions made on a formerly split worktree travel with it after its identity is confirmed.
    engine
        .edit(|edit| {
            edit.change_project(&works[0].to_string_lossy(), vec![ProjectChange::Name(Some("My app".into()))])
        })
        .unwrap();
    engine.edit(|edit| edit.request_folder_access(ProtectedFolder::Desktop)).unwrap();
    let projects = engine.reader().projects().unwrap();
    assert_eq!(
        (projects.len(), projects[0].id.as_str(), projects[0].session_count),
        (1, repository.to_str().unwrap(), 2)
    );
    assert_eq!(projects[0].name, "My app");
    assert!(!engine.sync().unwrap().changed, "an unchanged retry does not keep rewriting grouping");
    drop(engine);
    // The archived successful identity survives worktree cleanup and reopening.
    std::fs::remove_dir_all(&works[0]).unwrap();
    let mut engine = crate::test_support::engine(data.path(), home.path());
    engine.sync().unwrap();
    assert_eq!(engine.reader().projects().unwrap()[0].session_count, 2);
}

#[test]
fn empty_cleanup_and_invalid_git_do_not_create_confirmed_projects() {
    let home = tempfile::tempdir().unwrap();
    let host = HostEnv { home: home.path().into(), vars: Default::default() };
    let work = home.path().join("work/app");
    std::fs::create_dir_all(&work).unwrap();
    let empty = observe(&work, &host, &[]);
    assert_eq!(resolve(&empty, &host, &[]), ProjectAssignment::Pending);
    assert_eq!(empty.issue.unwrap().reason, GroupingReason::MissingMetadata);
    std::fs::write(work.join(".git"), "broken metadata").unwrap();
    let invalid = observe(&work, &host, &[]);
    assert_eq!(invalid.issue.unwrap().reason, GroupingReason::InvalidGit);
    assert_eq!(invalid.status, ObservationStatus::Missing);
}

#[test]
fn a_submodule_is_distinct_from_an_unreadable_linked_worktree() {
    let home = tempfile::tempdir().unwrap();
    let host = HostEnv { home: home.path().into(), vars: Default::default() };
    let work = home.path().join("submodule");
    let git = home.path().join("git/modules/submodule");
    std::fs::create_dir_all(&git).unwrap();
    std::fs::create_dir_all(&work).unwrap();
    std::fs::write(work.join(".git"), format!("gitdir: {}\n", git.display())).unwrap();
    assert_eq!(
        resolve(&observe(&work, &host, &[]), &host, &[]),
        ProjectAssignment::Project { root: work.to_string_lossy().into_owned() }
    );
}

#[test]
fn a_hidden_directory_does_not_reappear_while_its_project_identity_is_pending() {
    use catch_domain::ProjectEdit;
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = home.path().join("gone");
    let cwd = root.join("src");
    let mut engine = crate::test_support::engine(data.path(), home.path());
    crate::test_support::add(&mut engine.store, &[("hidden", &cwd)]);
    engine
        .store
        .set_projects(&[(
            "claude-code".into(),
            "hidden".into(),
            ProjectAssignment::Project { root: root.to_string_lossy().into_owned() },
        )])
        .unwrap();
    engine
        .store
        .put_observation(
            &Observation {
                cwd: cwd.to_string_lossy().into_owned(),
                status: ObservationStatus::Missing,
                levels: Vec::new(),
                issue: None,
                needs_recheck: false,
            },
            1,
        )
        .unwrap();
    engine
        .store
        .edit_project(&root.to_string_lossy(), &ProjectEdit { hidden: true, ..Default::default() })
        .unwrap();
    engine.sync().unwrap();
    assert_eq!(
        engine.reader().sessions(None, None, false, 10).unwrap().total,
        0,
        "a failed identity read must not undo the user's hide decision"
    );
    engine
        .edit(|edit| {
            edit.change_project(&root.to_string_lossy(), vec![catch_domain::ProjectChange::Hidden(false)])
        })
        .unwrap();
    assert_eq!(
        engine.reader().projects().unwrap()[0].id,
        catch_domain::PENDING_PROJECT_ID,
        "unhiding an unresolved project shows its conversations as pending immediately"
    );
}

#[test]
fn rechecking_legacy_directory_identities_preserves_deleted_projects_but_rejects_empty_ones() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let gone = home.path().join("notes");
    let empty = home.path().join("empty");
    std::fs::create_dir_all(&empty).unwrap();
    let mut engine = crate::test_support::engine(data.path(), home.path());
    crate::test_support::add(&mut engine.store, &[("gone", &gone), ("empty", &empty)]);
    for cwd in [&gone, &empty] {
        engine
            .store
            .put_observation(
                &Observation {
                    cwd: cwd.to_string_lossy().into_owned(),
                    status: ObservationStatus::Resolved,
                    levels: vec![DirLevel {
                        dir: cwd.to_string_lossy().into_owned(),
                        git: None,
                        markers: Vec::new(),
                        remote: None,
                        remote_unread: None,
                    }],
                    issue: None,
                    needs_recheck: true,
                },
                1,
            )
            .unwrap();
    }
    engine
        .store
        .edit_project(
            &gone.to_string_lossy(),
            &catch_domain::ProjectEdit {
                name: Some("My notes".into()),
                purpose: Some("Keep these notes".into()),
                ..Default::default()
            },
        )
        .unwrap();
    engine.sync().unwrap();
    let gone_session = engine.reader().session("claude-code", "gone").unwrap().unwrap();
    assert_eq!(
        gone_session.project_id,
        gone.to_string_lossy(),
        "a missing directory does not invalidate a confirmed legacy identity"
    );
    let projects = engine.reader().projects().unwrap();
    let notes = projects.iter().find(|p| p.id == gone_session.project_id).unwrap();
    assert_eq!((notes.name.as_str(), notes.purpose.as_deref()), ("My notes", Some("Keep these notes")));
    assert_eq!(
        engine.reader().session("claude-code", "empty").unwrap().unwrap().project_id,
        "",
        "an empty directory confirms no project and is unclassified"
    );
    assert!(!engine.reader().observation(&gone.to_string_lossy()).unwrap().unwrap().needs_recheck);
    assert!(!engine.sync().unwrap().changed);
}

#[cfg(unix)]
#[test]
fn git_directory_symlinks_respect_the_target_permission_policy() {
    let home = tempfile::tempdir().unwrap();
    let host = HostEnv { home: home.path().into(), vars: Default::default() };
    let work = home.path().join("work/app");
    let desktop = home.path().join("Desktop");
    let git = desktop.join("git-storage");
    std::fs::create_dir_all(&work).unwrap();
    std::fs::create_dir_all(&git).unwrap();
    std::os::unix::fs::symlink(&git, work.join(".git")).unwrap();
    let denied = observe_with(&work, &host, &[], &|path| !path.starts_with(&desktop));
    assert_eq!(
        denied.issue.unwrap().reason,
        GroupingReason::AccessRequired,
        "the symlink target needs admission before any following read"
    );
    let allowed = observe(&work, &host, &[]);
    assert_eq!(
        resolve(&allowed, &host, &[]),
        ProjectAssignment::Project { root: work.to_string_lossy().into_owned() }
    );
}

#[test]
fn legacy_directory_rechecks_retry_missing_git_metadata_until_repaired() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let work = home.path().join("work/app");
    let repository = home.path().join("repository");
    let git = repository.join(".git/worktrees/app");
    std::fs::create_dir_all(&work).unwrap();
    std::fs::write(work.join(".git"), format!("gitdir: {}\n", git.display())).unwrap();
    let mut engine = crate::test_support::engine(data.path(), home.path());
    crate::test_support::add(&mut engine.store, &[("repair", &work)]);
    engine
        .store
        .put_observation(
            &Observation {
                cwd: work.to_string_lossy().into_owned(),
                status: ObservationStatus::Resolved,
                levels: vec![DirLevel {
                    dir: work.to_string_lossy().into_owned(),
                    git: None,
                    markers: Vec::new(),
                    remote: None,
                    remote_unread: None,
                }],
                issue: None,
                needs_recheck: true,
            },
            1,
        )
        .unwrap();
    engine.sync().unwrap();
    assert!(
        engine.reader().observation(&work.to_string_lossy()).unwrap().unwrap().needs_recheck,
        "missing Git metadata must not freeze a legacy directory identity"
    );
    std::fs::create_dir_all(&git).unwrap();
    std::fs::write(git.join("commondir"), "../..\n").unwrap();
    engine.sync().unwrap();
    assert_eq!(
        engine.reader().session("claude-code", "repair").unwrap().unwrap().project_id,
        repository.to_string_lossy()
    );
    assert!(!engine.reader().observation(&work.to_string_lossy()).unwrap().unwrap().needs_recheck);
}

#[test]
fn pending_subdirectories_keep_their_original_merge_source_until_unmerged() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let source = home.path().join("source");
    let cwd = source.join("src");
    let target = home.path().join("target");
    std::fs::create_dir_all(&cwd).unwrap();
    std::fs::write(source.join(".git"), "gitdir: /missing/git-directory\n").unwrap();
    let mut engine = crate::test_support::engine(data.path(), home.path());
    crate::test_support::add(&mut engine.store, &[("merged", &cwd)]);
    engine
        .store
        .put_observation(
            &Observation {
                cwd: cwd.to_string_lossy().into_owned(),
                status: ObservationStatus::Missing,
                levels: vec![DirLevel {
                    dir: source.to_string_lossy().into_owned(),
                    git: Some(GitEntry::Linked { common_dir: None }),
                    markers: Vec::new(),
                    remote: None,
                    remote_unread: None,
                }],
                issue: None,
                needs_recheck: false,
            },
            1,
        )
        .unwrap();
    engine
        .store
        .set_projects(&[(
            "claude-code".into(),
            "merged".into(),
            ProjectAssignment::Project { root: source.to_string_lossy().into_owned() },
        )])
        .unwrap();
    engine.edit(|edit| edit.merge_project(&source.to_string_lossy(), &target.to_string_lossy())).unwrap();
    engine.sync().unwrap();
    assert_eq!(
        engine.reader().session("claude-code", "merged").unwrap().unwrap().project_id,
        target.to_string_lossy(),
        "projected merge targets must not replace the original source identity"
    );
    engine
        .edit(|edit| {
            edit.change_project(&target.to_string_lossy(), vec![catch_domain::ProjectChange::Hidden(true)])
        })
        .unwrap();
    engine.edit(|edit| edit.unmerge_project(&source.to_string_lossy())).unwrap();
    assert_eq!(
        engine.reader().session("claude-code", "merged").unwrap().unwrap().project_id,
        catch_domain::PENDING_PROJECT_ID
    );
    assert_eq!(
        engine.reader().sessions(None, None, false, 10).unwrap().total,
        1,
        "unmerge must not keep the source hidden with its former target"
    );
}

#[test]
fn recovered_subdirectories_move_original_root_hide_and_merge_decisions() {
    for hidden in [true, false] {
        let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let worktree = home.path().join("worktree");
        let cwd = worktree.join("src");
        let repository = home.path().join("repository");
        let git = repository.join(".git/worktrees/app");
        let target = home.path().join("target");
        std::fs::create_dir_all(&cwd).unwrap();
        std::fs::write(worktree.join(".git"), format!("gitdir: {}\n", git.display())).unwrap();
        let mut engine = crate::test_support::engine(data.path(), home.path());
        crate::test_support::add(&mut engine.store, &[("recover", &cwd)]);
        engine
            .store
            .put_observation(
                &Observation {
                    cwd: cwd.to_string_lossy().into_owned(),
                    status: ObservationStatus::Missing,
                    levels: vec![DirLevel {
                        dir: worktree.to_string_lossy().into_owned(),
                        git: Some(GitEntry::Linked { common_dir: None }),
                        markers: Vec::new(),
                        remote: None,
                        remote_unread: None,
                    }],
                    issue: None,
                    needs_recheck: false,
                },
                1,
            )
            .unwrap();
        engine
            .edit(|edit| {
                if hidden {
                    edit.change_project(
                        &worktree.to_string_lossy(),
                        vec![catch_domain::ProjectChange::Hidden(true)],
                    )
                } else {
                    edit.merge_project(&worktree.to_string_lossy(), &target.to_string_lossy())
                }
            })
            .unwrap();
        engine.sync().unwrap();
        std::fs::create_dir_all(&git).unwrap();
        std::fs::write(git.join("commondir"), "../..\n").unwrap();
        engine.sync().unwrap();
        assert_eq!(
            engine.reader().sessions(None, None, false, 10).unwrap().total,
            u32::from(!hidden),
            "recovery must preserve the original root's hidden decision"
        );
        assert_eq!(
            engine.reader().session("claude-code", "recover").unwrap().unwrap().project_id,
            if hidden { &repository } else { &target }.to_string_lossy(),
            "recovery must migrate original-root decisions to the confirmed repository"
        );
        if !hidden {
            engine.edit(|edit| edit.unmerge_project(&repository.to_string_lossy())).unwrap();
            assert_eq!(
                engine.reader().session("claude-code", "recover").unwrap().unwrap().project_id,
                repository.to_string_lossy(),
                "unmerge uses the confirmed repository after recovery"
            );
        }
    }
}
