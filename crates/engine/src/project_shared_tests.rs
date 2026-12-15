use super::*;

#[test]
fn recovering_one_subdirectory_preserves_shared_decisions_for_a_missing_sibling() {
    for hidden in [true, false] {
        let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let worktree = home.path().join("worktree");
        let live = worktree.join("src");
        let missing = worktree.join("docs");
        let repository = home.path().join("repository");
        let git = repository.join(".git/worktrees/app");
        let target = home.path().join("target");
        std::fs::create_dir_all(&live).unwrap();
        std::fs::create_dir_all(&missing).unwrap();
        std::fs::write(worktree.join(".git"), format!("gitdir: {}\n", git.display())).unwrap();
        let mut engine = crate::test_support::engine(data.path(), home.path());
        crate::test_support::add(&mut engine.store, &[("live", &live), ("missing", &missing)]);
        for cwd in [&live, &missing] {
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
        }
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
        std::fs::remove_dir_all(&missing).unwrap();
        std::fs::create_dir_all(&git).unwrap();
        std::fs::write(git.join("commondir"), "../..\n").unwrap();
        engine.sync().unwrap();
        assert_shared(&engine, hidden, &repository, &target);
        drop(engine);
        std::fs::remove_dir_all(&live).unwrap();
        let mut engine = crate::test_support::engine(data.path(), home.path());
        engine.sync().unwrap();
        assert_shared(&engine, hidden, &repository, &target);
        if !hidden {
            engine.edit(|edit| edit.unmerge_project(&repository.to_string_lossy())).unwrap();
            assert_shared(&engine, false, &repository, &repository);
        }
    }
}

fn assert_shared(engine: &crate::Engine, hidden: bool, repository: &Path, target: &Path) {
    assert_eq!(
        engine.reader().sessions(None, None, false, 10).unwrap().total,
        if hidden { 0 } else { 2 },
        "a missing sibling keeps the shared hidden decision when another directory recovers"
    );
    for id in ["live", "missing"] {
        assert_eq!(
            engine.reader().session("claude-code", id).unwrap().unwrap().project_id,
            if hidden { repository } else { target }.to_string_lossy(),
            "all historical observations of the same worktree share its confirmed identity"
        );
    }
}

#[test]
fn an_interrupted_shared_recovery_completes_from_archived_ancestor_facts() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let worktree = home.path().join("worktree");
    let live = worktree.join("src");
    let missing = worktree.join("docs");
    let repository = home.path().join("repository");
    let git = repository.join(".git/worktrees/app");
    std::fs::create_dir_all(&live).unwrap();
    std::fs::create_dir_all(&git).unwrap();
    std::fs::write(git.join("commondir"), "../..\n").unwrap();
    std::fs::write(worktree.join(".git"), format!("gitdir: {}\n", git.display())).unwrap();
    let mut engine = crate::test_support::engine(data.path(), home.path());
    crate::test_support::add(&mut engine.store, &[("live", &live), ("missing", &missing)]);
    let confirmed = observe(&live, &engine.host, &[]);
    engine.store.put_observation(&confirmed, 1).unwrap();
    engine
        .store
        .put_observation(
            &Observation {
                cwd: missing.to_string_lossy().into_owned(),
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
    // A prior attempt committed the confirmed identity and moved decisions before stopping.
    engine
        .store
        .edit_project(
            &repository.to_string_lossy(),
            &catch_domain::ProjectEdit { hidden: true, ..Default::default() },
        )
        .unwrap();
    engine.sync().unwrap();
    assert_shared(&engine, true, &repository, &repository);
}

#[test]
fn unrelated_or_different_git_entries_do_not_complete_historical_facts() {
    let mut pending = Observation {
        cwd: "/worktree/docs".into(),
        status: ObservationStatus::Missing,
        levels: vec![DirLevel {
            dir: "/worktree".into(),
            git: Some(GitEntry::Linked { common_dir: None }),
            markers: Vec::new(),
            remote: None,
            remote_unread: None,
        }],
        issue: None,
        needs_recheck: false,
    };
    let original = pending.clone();
    let mut known = Observation {
        cwd: "/other/src".into(),
        status: ObservationStatus::Resolved,
        levels: vec![DirLevel {
            dir: "/other".into(),
            git: Some(GitEntry::Linked { common_dir: Some("/repository/.git".into()) }),
            markers: Vec::new(),
            remote: None,
            remote_unread: None,
        }],
        issue: None,
        needs_recheck: false,
    };
    assert!(!complete_from(&mut pending, &known));
    known.levels[0].dir = "/worktree".into();
    known.levels[0].git = Some(GitEntry::Repository);
    assert!(!complete_from(&mut pending, &known));
    assert_eq!(pending, original);
}

#[test]
fn archived_confirmation_replays_decisions_without_any_pending_observation() {
    for cwd_fallback in [false, true] {
        let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let worktree = home.path().join("worktree");
        let cwd = worktree.join("src");
        let old_root = if cwd_fallback { &cwd } else { &worktree };
        let repository = home.path().join("repository");
        let git = repository.join(".git/worktrees/app");
        std::fs::create_dir_all(&cwd).unwrap();
        std::fs::create_dir_all(&git).unwrap();
        std::fs::write(git.join("commondir"), "../..\n").unwrap();
        std::fs::write(worktree.join(".git"), format!("gitdir: {}\n", git.display())).unwrap();
        let mut engine = crate::test_support::engine(data.path(), home.path());
        crate::test_support::add(&mut engine.store, &[("recover", &cwd)]);
        engine
            .store
            .put_observation_with_move(
                &observe(&cwd, &engine.host, &[]),
                1,
                Some((&old_root.to_string_lossy(), &repository.to_string_lossy())),
            )
            .unwrap();
        engine
            .store
            .set_projects(&[(
                "claude-code".into(),
                "recover".into(),
                ProjectAssignment::Project { root: old_root.to_string_lossy().into_owned() },
            )])
            .unwrap();
        engine
            .store
            .edit_project(
                &old_root.to_string_lossy(),
                &catch_domain::ProjectEdit {
                    name: Some("My project".into()),
                    hidden: true,
                    ..Default::default()
                },
            )
            .unwrap();
        engine.sync().unwrap();
        assert_eq!(engine.reader().sessions(None, None, false, 10).unwrap().total, 0);
        assert_eq!(
            engine.reader().session("claude-code", "recover").unwrap().unwrap().project_id,
            repository.to_string_lossy()
        );
        assert_eq!(
            engine.reader().project_edit(&repository.to_string_lossy()).unwrap().name.as_deref(),
            Some("My project")
        );
        assert!(!engine.sync().unwrap().changed, "completed migrations remain idempotent");
    }
}

#[test]
fn old_parent_observations_do_not_redirect_decisions_on_a_new_independent_project() {
    for hidden in [true, false] {
        let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let parent = home.path().join("parent");
        let child = parent.join("child");
        let sub = child.join("sub");
        let target = home.path().join("target");
        std::fs::create_dir_all(parent.join(".git")).unwrap();
        std::fs::create_dir_all(&sub).unwrap();
        let mut engine = crate::test_support::engine(data.path(), home.path());
        let old = observe(&child, &engine.host, &[]);
        std::fs::create_dir_all(child.join(".git")).unwrap();
        let independent = observe(&sub, &engine.host, &[]);
        crate::test_support::add(&mut engine.store, &[("old", &child), ("new", &sub)]);
        engine.store.put_observation(&old, 1).unwrap();
        engine.store.put_observation(&independent, 2).unwrap();
        engine
            .store
            .set_projects(&[
                (
                    "claude-code".into(),
                    "old".into(),
                    ProjectAssignment::Project { root: parent.to_string_lossy().into_owned() },
                ),
                (
                    "claude-code".into(),
                    "new".into(),
                    ProjectAssignment::Project { root: child.to_string_lossy().into_owned() },
                ),
            ])
            .unwrap();
        engine
            .edit(|edit| {
                if hidden {
                    edit.change_project(
                        &child.to_string_lossy(),
                        vec![catch_domain::ProjectChange::Hidden(true)],
                    )
                } else {
                    edit.merge_project(&child.to_string_lossy(), &target.to_string_lossy())
                }
            })
            .unwrap();
        assert_eq!(
            engine.reader().session("claude-code", "old").unwrap().unwrap().project_id,
            parent.to_string_lossy(),
            "a decision on the new project cannot change the historical parent project"
        );
        assert_eq!(
            engine.reader().project_edit(&child.to_string_lossy()).unwrap().hidden,
            hidden,
            "the independent project's own decision remains attached to it"
        );
        assert_eq!(
            engine.reader().session("claude-code", "new").unwrap().unwrap().project_id,
            if hidden { &child } else { &target }.to_string_lossy()
        );
    }
}
