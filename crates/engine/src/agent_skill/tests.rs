use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use catch_domain::{AgentId, AgentSkill, AgentSkills, HostEnv};
use catch_source::{AgentSetup, SourceAdapter};

use super::{
    MARKER, Skill, SkillError, SkillState, folder, install, overview, refresh, remove, setup, state, undo,
};
use crate::test_support::{Files, Prompts, SETUP, adapter};

const COMMAND: &str = "catch-test";

fn host(home: &Path) -> HostEnv {
    HostEnv { home: home.to_owned(), vars: BTreeMap::new() }
}

fn skill(library: &Path) -> Skill<'_> {
    Skill { command: COMMAND, library }
}

/// Every file under `root` with its contents, to show that nothing changed.
fn tree(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut files = BTreeMap::new();
    for entry in fs::read_dir(root).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            files.extend(tree(&path));
        } else {
            files.insert(path.clone(), fs::read(&path).unwrap());
        }
    }
    files
}

#[test]
fn installs_into_the_agents_skills_folder_and_removes_only_its_own_folder() {
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    let library = Path::new("/Users/me/Catch Sessions");

    // An agent the user has never run has no configuration directory, and installing makes none.
    assert_eq!(state(&SETUP, &host, skill(library)), SkillState::NoConfigDirectory);
    assert!(matches!(install(&SETUP, &host, skill(library)), Err(SkillError::NoConfigDirectory { .. })));
    assert_eq!(fs::read_dir(home.path()).unwrap().count(), 0);

    let config = home.path().join(SETUP.default_config_directory);
    let theirs = config.join(SETUP.skills_folder).join("theirs");
    fs::create_dir_all(&theirs).unwrap();
    fs::write(theirs.join("SKILL.md"), "the user's own skill").unwrap();
    assert_eq!(state(&SETUP, &host, skill(library)), SkillState::Absent);

    install(&SETUP, &host, skill(library)).unwrap();
    let ours = folder(&SETUP, &host, COMMAND);
    assert_eq!(ours, config.join(SETUP.skills_folder).join(COMMAND));
    let text = fs::read_to_string(ours.join("SKILL.md")).unwrap();
    assert!(text.starts_with(&format!("---\nname: {COMMAND}\n")));
    assert!(text.contains(&serde_json::to_string(library).unwrap()));
    assert!(text.contains("AGENTS.md") && text.contains("Markdown"));
    assert!(!text.contains("{{") && !text.contains("PATH"));
    assert_eq!(state(&SETUP, &host, skill(library)), SkillState::Installed);
    let installed = tree(&ours);
    install(&SETUP, &host, skill(library)).unwrap();
    assert_eq!(tree(&ours), installed);

    remove(&SETUP, &host, COMMAND).unwrap();
    assert!(!ours.exists());
    assert_eq!(fs::read_to_string(theirs.join("SKILL.md")).unwrap(), "the user's own skill");
    assert_eq!(state(&SETUP, &host, skill(library)), SkillState::Absent);
    remove(&SETUP, &host, COMMAND).unwrap();
}

#[test]
fn a_copy_naming_another_library_is_replaced() {
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    fs::create_dir(home.path().join(SETUP.default_config_directory)).unwrap();
    let (before, after) =
        (Path::new("/Users/me/Catch Sessions"), Path::new("/Volumes/External/Catch Sessions"));

    install(&SETUP, &host, skill(before)).unwrap();
    assert_eq!(state(&SETUP, &host, skill(after)), SkillState::Outdated);
    install(&SETUP, &host, skill(after)).unwrap();
    assert_eq!(state(&SETUP, &host, skill(after)), SkillState::Installed);
    let text = fs::read_to_string(folder(&SETUP, &host, COMMAND).join("SKILL.md")).unwrap();
    assert!(text.contains(&after.display().to_string()) && !text.contains(&before.display().to_string()));
}

/// What the user did to Catch's folder, and how.
type Change = (&'static str, fn(&Path));

#[test]
fn a_folder_catch_did_not_write_or_that_changed_since_is_left_as_it_is() {
    let changes: [Change; 5] = [
        ("an edited entry", |folder| fs::write(folder.join("SKILL.md"), "the user's edit").unwrap()),
        ("a deleted entry", |folder| fs::remove_file(folder.join("SKILL.md")).unwrap()),
        ("an added entry", |folder| fs::write(folder.join("notes.md"), "the user's notes").unwrap()),
        ("no marker", |folder| fs::remove_file(folder.join(MARKER)).unwrap()),
        ("a marker naming a file outside", |folder| {
            let marker = r#"{"entries":{"SKILL.md":"x","../outside.md":"x"}}"#;
            fs::write(folder.join(MARKER), marker).unwrap();
        }),
    ];
    let library = Path::new("/Users/me/Catch Sessions");
    for (change, apply) in changes {
        let home = tempfile::tempdir().unwrap();
        let host = host(home.path());
        fs::create_dir(home.path().join(SETUP.default_config_directory)).unwrap();
        install(&SETUP, &host, skill(library)).unwrap();
        let ours = folder(&SETUP, &host, COMMAND);
        apply(&ours);
        let outside = ours.parent().unwrap().join("outside.md");
        fs::write(&outside, "kept").unwrap();
        let before = tree(home.path());

        assert_eq!(state(&SETUP, &host, skill(library)), SkillState::Foreign, "{change}");
        assert!(
            matches!(install(&SETUP, &host, skill(library)), Err(SkillError::FolderTaken { .. })),
            "{change}"
        );
        assert!(matches!(remove(&SETUP, &host, COMMAND), Err(SkillError::FolderTaken { .. })), "{change}");
        assert_eq!(tree(home.path()), before, "{change}");
    }
}

#[test]
fn a_failed_install_takes_back_only_what_it_wrote() {
    let home = tempfile::tempdir().unwrap();
    let ours = home.path().join(COMMAND);
    let entries = skill(Path::new("/Users/me/Catch Sessions")).entries();
    fs::create_dir(&ours).unwrap();
    for name in entries.keys().copied().chain([MARKER]) {
        fs::write(ours.join(name), "written").unwrap();
    }
    fs::write(ours.join("notes.md"), "saved meanwhile").unwrap();

    undo(&ours, &entries);
    assert_eq!(tree(home.path()), BTreeMap::from([(ours.join("notes.md"), b"saved meanwhile".to_vec())]));
    fs::remove_file(ours.join("notes.md")).unwrap();
    undo(&ours, &entries);
    assert!(!ours.exists());
}

/// Two agents Catch reads, each in its own configuration directory.
fn agents() -> [SourceAdapter; 2] {
    let other = AgentSetup {
        config_variable: "CATCH_OTHER_AGENT_HOME",
        default_config_directory: ".catch-other-agent",
        ..SETUP
    };
    let mut second = adapter(Files(Vec::new(), None), Prompts);
    (second.id, second.setup) = (AgentId("other-agent".into()), other);
    [adapter(Files(Vec::new(), None), Prompts), second]
}

#[test]
fn settings_offer_the_skill_without_a_bundled_command() {
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    let agents = agents();
    fs::create_dir(home.path().join(SETUP.default_config_directory)).unwrap();
    let library = home.path().join("Catch Sessions");
    let skill_of = |agent: &SourceAdapter, state| AgentSkill {
        agent: agent.id.clone(),
        folder: folder(&agent.setup, &host, COMMAND).display().to_string(),
        state,
    };
    let offered = AgentSkills {
        library: None,
        command: COMMAND.into(),
        agents: vec![
            skill_of(&agents[0], SkillState::Absent),
            skill_of(&agents[1], SkillState::NoConfigDirectory),
        ],
    };
    assert_eq!(overview(&agents, &host, skill(&library)), offered);
    assert!(std::ptr::eq(setup(&agents, "other-agent").unwrap(), &agents[1].setup));
    assert!(matches!(setup(&agents, "unknown"), Err(SkillError::UnknownAgent { .. })));
}

#[test]
fn startup_refresh_follows_the_committed_root_before_its_guide_is_ready() {
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let host = host(&home);
    let agents = agents();
    let setup = agents[0].setup;
    let command = catch_domain::BuildChannel::current().command();
    fs::create_dir(setup.config_path(&host)).unwrap();
    install(&setup, &host, Skill { command, library: &home.join("old") }).unwrap();
    let data = crate::test_support::dir(&home, "data");
    crate::markdown_library::ensure_default(&data).unwrap();
    let root = data.join("Catch Sessions");
    fs::remove_dir(&root).unwrap();
    assert!(super::library(&data).is_err());
    super::Profile::open(host.clone(), agents.into(), &data);
    assert_eq!(state(&setup, &host, Skill { command, library: &root }), SkillState::Installed);
}

#[test]
fn a_blocked_skill_can_follow_an_offline_root_after_the_conflict_clears() {
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let host = host(&home);
    let agents = agents();
    let setup = agents[0].setup;
    let command = catch_domain::BuildChannel::current().command();
    fs::create_dir(setup.config_path(&host)).unwrap();
    let old = home.join("old");
    let previous = Skill { command, library: &old };
    install(&setup, &host, previous).unwrap();
    let data = home.join("data");
    let mut app = crate::test_support::engine(&data, &home);
    app.store.finish_first_run(1).unwrap();
    crate::markdown_library::ensure_default(&data).unwrap();
    let root = data.join("Catch Sessions");
    fs::remove_dir(&root).unwrap();
    fs::write(&root, "conflict").unwrap();
    app.skills = Some(super::Profile::open(host.clone(), agents.into(), &data));
    app.sync().unwrap();
    assert_eq!(state(&setup, &host, previous), SkillState::Installed);
    fs::remove_file(&root).unwrap();
    app.sync().unwrap();
    assert!(!root.exists());
    assert!(super::library(&data).is_err());
    assert_eq!(state(&setup, &host, Skill { command, library: &root }), SkillState::Installed);
}

#[test]
#[cfg(unix)]
fn refresh_never_redirects_a_managed_skill_through_a_link() {
    use std::os::unix::fs::symlink;
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let host = host(&home);
    let agents = agents();
    let setup = agents[0].setup;
    let command = catch_domain::BuildChannel::current().command();
    let old = home.join("old");
    let previous = Skill { command, library: &old };
    fs::create_dir(setup.config_path(&host)).unwrap();
    install(&setup, &host, previous).unwrap();
    let data = crate::test_support::dir(&home, "data");
    crate::markdown_library::ensure_default(&data).unwrap();
    let root = data.join("Catch Sessions");
    let other = crate::test_support::dir(&home, "other");
    fs::remove_dir(&root).unwrap();
    symlink(&other, &root).unwrap();
    let profile = super::Profile::open(host.clone(), agents.into(), &data);
    assert_eq!(state(&setup, &host, previous), SkillState::Installed);
    profile.follow(&root.join("offline"));
    assert_eq!(state(&setup, &host, previous), SkillState::Installed);
    fs::remove_file(&root).unwrap();
    fs::create_dir(&root).unwrap();
    symlink(other.join("guide"), root.join("AGENTS.md")).unwrap();
    profile.follow(&root);
    assert_eq!(state(&setup, &host, previous), SkillState::Installed);
    let mut app = crate::test_support::engine(&data, &home);
    app.store.finish_first_run(1).unwrap();
    app.edit(|edit| edit.set_markdown_generation(false)).unwrap();
    app.skills = Some(profile);
    app.sync().unwrap();
    assert_eq!(state(&setup, &host, previous), SkillState::Installed);
    fs::remove_file(root.join("AGENTS.md")).unwrap();
    fs::write(root.join("AGENTS.md"), "private guide").unwrap();
    assert!(!app.sync().unwrap().changed);
    assert_eq!(state(&setup, &host, Skill { command, library: &root }), SkillState::Installed);
    assert_eq!(crate::markdown_library::generation(&data).unwrap(), catch_domain::MarkdownGeneration::Paused);
    assert_eq!(fs::read_to_string(root.join("AGENTS.md")).unwrap(), "private guide");
}

#[test]
fn a_later_sync_updates_the_installed_skill_when_the_move_can_commit() {
    let temp = tempfile::tempdir().unwrap();
    let home = fs::canonicalize(temp.path()).unwrap();
    let host = host(&home);
    let agents = agents();
    let setup = agents[0].setup;
    let data = home.join("data");
    let mut app = crate::test_support::engine(&data, &home);
    app.store.finish_first_run(1).unwrap();
    crate::markdown_library::ensure_default(&data).unwrap();
    app.sync().unwrap();
    let old = data.join("Catch Sessions");
    let new = home.join("new");
    fs::create_dir(setup.config_path(&host)).unwrap();
    let command = catch_domain::BuildChannel::current().command();
    install(&setup, &host, Skill { command, library: &old }).unwrap();
    let manifest = data.join("markdown-library.json");
    let mut value: serde_json::Value = serde_json::from_slice(&fs::read(&manifest).unwrap()).unwrap();
    value["pending_move"] = serde_json::json!({"stage": home.join("stage"), "destination": new, "files":[]});
    fs::write(&manifest, value.to_string()).unwrap();
    assert!(crate::markdown_library::ensure_default(&data).is_err());
    app.skills = Some(super::Profile::open(host.clone(), agents.into(), &data));
    app.markdown_current = false;
    app.sync().unwrap();
    fs::create_dir(&new).unwrap();
    app.sync().unwrap();
    assert_eq!(super::library(&data).unwrap(), new);
    assert_eq!(state(&setup, &host, Skill { command, library: &new }), SkillState::Installed);
}

#[test]
fn an_update_or_a_move_of_the_library_replaces_only_catchs_copies() {
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    let [first, second] = agents();
    for agent in [&first, &second] {
        fs::create_dir(agent.setup.config_path(&host)).unwrap();
    }
    let (before, after) = (home.path().join("Old").join(COMMAND), home.path().join("New").join(COMMAND));
    install(&first.setup, &host, skill(&before)).unwrap();
    let adapters = [first, second];

    refresh(&adapters, &host, skill(&after));
    assert_eq!(state(&adapters[0].setup, &host, skill(&after)), SkillState::Installed);
    // The user did not ask for the second agent's.
    assert_eq!(state(&adapters[1].setup, &host, skill(&after)), SkillState::Absent);

    // A copy the user changed stays theirs.
    let ours = folder(&adapters[0].setup, &host, COMMAND);
    fs::write(ours.join("notes.md"), "the user's notes").unwrap();
    let kept = tree(home.path());
    refresh(&adapters, &host, skill(&before));
    assert_eq!(tree(home.path()), kept);
}

#[test]
fn one_agents_unreadable_folder_leaves_the_others_rows_and_stays_as_it_is() {
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    let agents = agents();
    let library = home.path().join("Catch Sessions");
    fs::create_dir(agents[1].setup.config_path(&host)).unwrap();
    // A marker that cannot be read as a file, as one the user may not read would be.
    let ours = folder(&agents[0].setup, &host, COMMAND);
    fs::create_dir_all(ours.join(MARKER)).unwrap();

    let rows = overview(&agents, &host, skill(&library)).agents;
    let SkillState::Unreadable { path, .. } = &rows[0].state else { panic!("{rows:?}") };
    assert_eq!(*path, ours.join(MARKER).display().to_string());
    assert_eq!(rows[1].state, SkillState::Absent);

    // Whose the folder is cannot be told, so nothing changes it.
    let kept = tree(home.path());
    assert!(matches!(install(&agents[0].setup, &host, skill(&library)), Err(SkillError::Failed { .. })));
    assert!(matches!(remove(&agents[0].setup, &host, COMMAND), Err(SkillError::Failed { .. })));
    refresh(&agents, &host, skill(&library));
    assert_eq!(tree(home.path()), kept);
    assert!(ours.join(MARKER).is_dir());
}

#[test]
fn a_legacy_installation_requires_an_explicit_update_to_read_markdown() {
    let home = tempfile::tempdir().unwrap();
    let host = host(home.path());
    let agents = agents();
    let setup = &agents[0].setup;
    let ours = folder(setup, &host, COMMAND);
    fs::create_dir_all(&ours).unwrap();
    fs::write(ours.join("SKILL.md"), "legacy").unwrap();
    let digest = super::digest_of(b"legacy");
    fs::write(ours.join(MARKER), serde_json::json!({"entries":{"SKILL.md":digest}}).to_string()).unwrap();
    let current = skill(home.path());
    refresh(&agents, &host, current);
    assert_eq!(fs::read_to_string(ours.join("SKILL.md")).unwrap(), "legacy");
    assert_eq!(state(setup, &host, current), SkillState::Outdated);
    install(setup, &host, current).unwrap();
    assert_eq!(state(setup, &host, current), SkillState::Installed);
}
