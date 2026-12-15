use std::path::{Path, PathBuf};

use catch_domain::{BuildChannel, HostEnv, PENDING_PROJECT_ID, ProjectAssignment};
use catch_store::Writer;

use crate::test_support::{add, host};

fn sibling_profile(current: &Path) -> PathBuf {
    let channel = if BuildChannel::current() == BuildChannel::Stable {
        BuildChannel::Dev
    } else {
        BuildChannel::Stable
    };
    channel_profile(current, channel)
}

fn channel_profile(current: &Path, channel: BuildChannel) -> PathBuf {
    current.parent().unwrap().join(if cfg!(target_os = "macos") {
        channel.product_name()
    } else if cfg!(windows) {
        channel.identifier()
    } else {
        channel.linux_directory()
    })
}

fn archived_worktree(host: &HostEnv, root: &Path, session: &str, profile: &Path) -> (PathBuf, PathBuf) {
    let cwd = root.join("original-worktree");
    let repository = root.join("origin");
    let git = repository.join(".git/worktrees/original");
    std::fs::create_dir_all(&cwd).unwrap();
    std::fs::create_dir_all(&git).unwrap();
    std::fs::write(git.join("commondir"), "../..\n").unwrap();
    std::fs::write(cwd.join(".git"), format!("gitdir: {}\n", git.display())).unwrap();
    let mut old = Writer::open(profile).unwrap();
    add(&mut old, &[(session, &cwd)]);
    old.put_observation(&crate::project::observe(&cwd, host, &[]), 1).unwrap();
    drop(old);
    (cwd, repository)
}

struct Case {
    engine: crate::Engine,
    old_profile: PathBuf,
    cwd: PathBuf,
    repository: PathBuf,
    profile: PathBuf,
    home: tempfile::TempDir,
}

fn case(existing: bool) -> Case {
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    let profile = catch_store::default_data_dir(&host);
    let old_profile = sibling_profile(&profile);
    let (cwd, repository) = archived_worktree(&host, &home.path().join("qa"), "old", &old_profile);
    let known = home.path().join("known");
    std::fs::create_dir_all(&known).unwrap();
    std::fs::write(
        known.join(".git"),
        format!("gitdir: {}\n", repository.join(".git/worktrees/original").display()),
    )
    .unwrap();
    let mut engine = crate::Engine::new(Writer::open(&profile).unwrap(), Vec::new(), host.clone());
    add(&mut engine.store, &[("old", &cwd)]);
    if existing {
        add(&mut engine.store, &[("known", &known)]);
        let recorded = crate::project::observe(&known, &host, &[]);
        engine.store.put_observation(&recorded, 1).unwrap();
        engine
            .store
            .set_projects(&[(
                "claude-code".into(),
                "known".into(),
                ProjectAssignment::Project { root: repository.to_string_lossy().into_owned() },
            )])
            .unwrap();
    }
    std::fs::remove_dir_all(home.path().join("qa")).unwrap();
    Case { engine, old_profile, cwd, repository, profile, home }
}

#[test]
fn a_deleted_worktree_automatically_returns_to_its_existing_historical_project() {
    let mut case = case(true);
    case.engine.sync().unwrap();
    assert_eq!(
        case.engine.reader().session("claude-code", "old").unwrap().unwrap().project_id,
        case.repository.to_string_lossy(),
        "a confirmed historical identity must survive its deleted working directory"
    );
    assert_eq!(case.engine.reader().projects().unwrap().len(), 1);
    assert!(!case.engine.sync().unwrap().changed);
    let host = case.engine.host.clone();
    drop(case.engine);
    std::fs::remove_dir_all(&case.old_profile).unwrap();
    let mut engine = crate::Engine::new(Writer::open(&case.profile).unwrap(), Vec::new(), host);
    engine.sync().unwrap();
    assert_eq!(engine.reader().projects().unwrap()[0].session_count, 2);
    assert_ne!(engine.reader().projects().unwrap()[0].id, PENDING_PROJECT_ID);
}

#[test]
fn historical_evidence_cannot_create_a_project_that_is_not_already_known() {
    let mut case = case(false);
    case.engine.sync().unwrap();
    assert_eq!(case.engine.reader().projects().unwrap()[0].id, PENDING_PROJECT_ID);
}

#[test]
fn a_new_source_file_cannot_borrow_another_conversations_historical_identity() {
    let mut case = case(true);
    add(&mut case.engine.store, &[("new", &case.cwd)]);
    case.engine.sync().unwrap();
    for id in ["old", "new"] {
        assert_eq!(
            case.engine.reader().session("claude-code", id).unwrap().unwrap().project_id,
            PENDING_PROJECT_ID
        );
    }
}

#[test]
fn conflicting_channel_histories_leave_the_conversation_pending() {
    let mut case = case(true);
    let third = if BuildChannel::current() == BuildChannel::Nightly {
        BuildChannel::Internal
    } else {
        BuildChannel::Nightly
    };
    let old = Writer::open(&case.old_profile).unwrap();
    let mut conflicting = old.reader().observation(&case.cwd.to_string_lossy()).unwrap().unwrap();
    drop(old);
    conflicting.levels[0].git = Some(catch_domain::GitEntry::Linked {
        common_dir: Some(case.home.path().join("different/.git").to_string_lossy().into_owned()),
    });
    let mut other = Writer::open(&channel_profile(&case.profile, third)).unwrap();
    add(&mut other, &[("old", &case.cwd)]);
    other.put_observation(&conflicting, 2).unwrap();
    drop(other);
    case.engine.sync().unwrap();
    assert_eq!(
        case.engine.reader().session("claude-code", "old").unwrap().unwrap().project_id,
        PENDING_PROJECT_ID
    );
}

#[test]
fn incomplete_legacy_git_reads_do_not_count_as_historical_proof() {
    let mut case = case(true);
    let mut old = Writer::open(&case.old_profile).unwrap();
    let mut incomplete = old.reader().observation(&case.cwd.to_string_lossy()).unwrap().unwrap();
    incomplete.levels[0].git = Some(catch_domain::GitEntry::Linked { common_dir: None });
    old.put_observation(&incomplete, 2).unwrap();
    drop(old);
    case.engine.sync().unwrap();
    assert_eq!(
        case.engine.reader().session("claude-code", "old").unwrap().unwrap().project_id,
        PENDING_PROJECT_ID
    );
}

#[test]
fn historical_recovery_keeps_current_manual_hidden_and_merged_decisions() {
    for action in ["assign", "hide", "merge"] {
        let mut case = case(true);
        let chosen = case.home.path().join("chosen").to_string_lossy().into_owned();
        case.engine
            .edit(|edit| match action {
                "assign" => edit.assign_session("claude-code", "old", Some(&chosen)),
                "hide" => edit.change_project(
                    &case.cwd.to_string_lossy(),
                    vec![catch_domain::ProjectChange::Hidden(true)],
                ),
                _ => edit.merge_project(&case.cwd.to_string_lossy(), &chosen),
            })
            .unwrap();
        case.engine.sync().unwrap();
        let expected = if action == "hide" { case.cwd.to_string_lossy().into_owned() } else { chosen };
        assert_eq!(
            case.engine.reader().session("claude-code", "old").unwrap().unwrap().project_id,
            expected,
            "current decision: {action}"
        );
        assert_eq!(
            case.engine.reader().sessions(None, None, false, 10).unwrap().total,
            if action == "hide" { 1 } else { 2 }
        );
    }
}

#[test]
fn recovery_applies_the_existing_targets_hidden_and_merged_decisions() {
    for hidden in [true, false] {
        let mut case = case(true);
        let target = case.home.path().join("target").to_string_lossy().into_owned();
        case.engine
            .edit(|edit| {
                if hidden {
                    edit.change_project(
                        &case.repository.to_string_lossy(),
                        vec![catch_domain::ProjectChange::Hidden(true)],
                    )
                } else {
                    edit.merge_project(&case.repository.to_string_lossy(), &target)
                }
            })
            .unwrap();
        case.engine.sync().unwrap();
        assert_eq!(
            case.engine.reader().sessions(None, None, false, 10).unwrap().total,
            if hidden { 0 } else { 2 }
        );
        if !hidden {
            assert_eq!(
                case.engine.reader().session("claude-code", "old").unwrap().unwrap().project_id,
                target
            );
        }
    }
}

#[test]
fn excluded_conversations_and_observations_are_not_restored_from_other_channels() {
    let mut case = case(true);
    case.engine.edit(|edit| edit.exclude_dir(&case.cwd)).unwrap();
    case.engine.sync().unwrap();
    assert!(case.engine.reader().session("claude-code", "old").unwrap().is_none());
    assert!(case.engine.reader().observation(&case.cwd.to_string_lossy()).unwrap().is_none());
}

#[test]
fn an_unreadable_donor_does_not_fence_the_current_profile() {
    let mut case = case(true);
    std::fs::write(case.old_profile.join("archive.db"), b"not a database").unwrap();
    case.engine.sync().unwrap();
    assert_eq!(
        case.engine.reader().session("claude-code", "old").unwrap().unwrap().project_id,
        PENDING_PROJECT_ID
    );
    assert_eq!(case.engine.reader().sessions(None, None, false, 10).unwrap().total, 2);
}

#[test]
fn an_explicit_profile_does_not_recover_from_other_channel_archives() {
    let mut case = case(true);
    case.engine.host.vars.insert("CATCH_DATA_DIR".into(), case.profile.as_os_str().to_owned());
    case.engine.sync().unwrap();
    assert_eq!(
        case.engine.reader().session("claude-code", "old").unwrap().unwrap().project_id,
        PENDING_PROJECT_ID
    );
}

#[test]
fn committed_historical_evidence_is_grouped_after_a_restart_before_index_assignment() {
    for pending in [true, false] {
        let mut case = case(true);
        let old = Writer::open(&case.old_profile).unwrap();
        let confirmed = old.reader().observation(&case.cwd.to_string_lossy()).unwrap().unwrap();
        drop(old);
        case.engine
            .store
            .set_projects(&[(
                "claude-code".into(),
                "old".into(),
                if pending {
                    ProjectAssignment::Pending
                } else {
                    ProjectAssignment::Project { root: case.cwd.to_string_lossy().into_owned() }
                },
            )])
            .unwrap();
        case.engine.store.put_observation(&confirmed, 2).unwrap();
        let host = case.engine.host.clone();
        drop(case.engine);
        std::fs::remove_dir_all(&case.old_profile).unwrap();
        let mut engine = crate::Engine::new(Writer::open(&case.profile).unwrap(), Vec::new(), host);
        engine.sync().unwrap();
        assert_eq!(
            engine.reader().session("claude-code", "old").unwrap().unwrap().project_id,
            case.repository.to_string_lossy()
        );
        assert!(!engine.sync().unwrap().changed);
    }
}

#[test]
fn a_partial_import_does_not_acknowledge_old_conversations_before_the_complete_pass() {
    let mut case = case(true);
    let old = Writer::open(&case.old_profile).unwrap();
    let confirmed = old.reader().observation(&case.cwd.to_string_lossy()).unwrap().unwrap();
    drop(old);
    case.engine
        .store
        .set_projects(&[("claude-code".into(), "old".into(), ProjectAssignment::Pending)])
        .unwrap();
    case.engine.store.put_observation(&confirmed, 2).unwrap();
    add(&mut case.engine.store, &[("new", &case.cwd)]);
    case.engine.group_projects(&mut std::collections::HashMap::new(), catch_store::GroupScope::New).unwrap();
    assert_eq!(
        case.engine.reader().session("claude-code", "old").unwrap().unwrap().project_id,
        PENDING_PROJECT_ID
    );
    assert!(
        case.engine
            .reader()
            .sessions_to_group(catch_store::GroupScope::NewAndUnresolved)
            .unwrap()
            .iter()
            .any(|session| session.session_id == "old")
    );
    case.engine.sync().unwrap();
    for id in ["old", "new"] {
        assert_eq!(
            case.engine.reader().session("claude-code", id).unwrap().unwrap().project_id,
            case.repository.to_string_lossy()
        );
    }
    assert!(
        case.engine.reader().sessions_to_group(catch_store::GroupScope::NewAndUnresolved).unwrap().is_empty()
    );
}

#[test]
fn recognized_markers_are_evidence_but_unknown_markers_and_directory_fallbacks_are_not() {
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    let cwd = home.path().join("project").to_string_lossy().into_owned();
    let mut observation = catch_domain::Observation {
        cwd: cwd.clone(),
        status: catch_domain::ObservationStatus::Resolved,
        levels: vec![catch_domain::DirLevel {
            dir: cwd.clone(),
            git: None,
            markers: Vec::new(),
            remote: None,
            remote_unread: None,
        }],
        issue: None,
        needs_recheck: false,
    };
    assert!(crate::project::historical_root(&observation, &host, &[]).is_none());
    observation.levels[0].markers.push("unknown.marker".into());
    assert!(crate::project::historical_root(&observation, &host, &[]).is_none());
    observation.levels[0].markers.push("Cargo.toml".into());
    assert_eq!(crate::project::historical_root(&observation, &host, &[]), Some(cwd));
    observation.needs_recheck = true;
    assert!(crate::project::historical_root(&observation, &host, &[]).is_none());
}
