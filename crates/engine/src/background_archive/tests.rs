use super::*;
use std::cell::RefCell;

#[derive(Default)]
struct Fake {
    loaded: RefCell<bool>,
    calls: RefCell<Vec<&'static str>>,
    fail_unload: bool,
    fail_load: bool,
    authorization: RefCell<launchd::Authorization>,
}
impl launchd::Runner for Fake {
    fn authorization(&self, _: &Path) -> io::Result<launchd::Authorization> {
        Ok(*self.authorization.borrow())
    }
    fn loaded(&self, _: &str) -> io::Result<bool> {
        Ok(*self.loaded.borrow())
    }
    fn unload(&self, _: &str) -> io::Result<()> {
        self.calls.borrow_mut().push("unload");
        if self.fail_unload {
            return Err(io::Error::other("unload failed"));
        }
        *self.loaded.borrow_mut() = false;
        Ok(())
    }
    fn load(&self, _: &Path) -> io::Result<()> {
        self.calls.borrow_mut().push("load");
        if self.fail_load {
            return Err(io::Error::other("load failed"));
        }
        *self.loaded.borrow_mut() = true;
        Ok(())
    }
}
fn service(root: &Path, channel: BuildChannel) -> Service {
    let resources = root.join(format!("{}.app/Contents/Resources", channel.product_name()));
    fs::create_dir_all(resources.join("background")).unwrap();
    fs::write(resources.join("background").join(HELPER), "helper").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(resources.join("background").join(HELPER), fs::Permissions::from_mode(0o755))
            .unwrap();
    }
    fs::write(resources.parent().unwrap().join("Info.plist"), "plist").unwrap();
    let host = HostEnv { home: root.to_path_buf(), vars: Default::default() };
    Service::new(&resources, &root.join(channel.product_name()), &host, channel, &[])
}
#[test]
fn registration_repeated_launch_upgrade_and_disable_reconcile() {
    let root = tempfile::tempdir().unwrap();
    let mut service = service(root.path(), BuildChannel::Internal);
    let runner = Fake::default();
    save_preference(&service.data, true, &service.source_snapshot().unwrap()).unwrap();
    assert!(service.reconcile(&runner, true).unwrap());
    assert!(service.reconcile(&runner, true).unwrap());
    assert_eq!(*runner.calls.borrow(), ["load"]);
    let moved = root.path().join("Moved.app");
    fs::rename(root.path().join("Catch Internal.app"), &moved).unwrap();
    service.helper = moved.join("Contents/Resources/background").join(HELPER);
    assert!(service.reconcile(&runner, true).unwrap());
    assert_eq!(*runner.calls.borrow(), ["load", "unload", "load"]);
    save_preference(&service.data, false, &service.source_snapshot().unwrap()).unwrap();
    assert!(!service.reconcile(&runner, false).unwrap());
    assert!(!service.reconcile(&runner, false).unwrap());
    assert!(!service.plist.exists());
    assert!(!enabled(&service.data).unwrap());
}
#[test]
fn disable_failure_keeps_opt_out_and_registration_failure_can_retry() {
    let root = tempfile::tempdir().unwrap();
    let service = service(root.path(), BuildChannel::Stable);
    let failed = Fake { fail_load: true, ..Fake::default() };
    assert!(service.reconcile(&failed, true).is_err());
    let runner = Fake::default();
    assert!(service.reconcile(&runner, true).unwrap());
    save_preference(&service.data, false, &service.source_snapshot().unwrap()).unwrap();
    let failed = Fake { loaded: RefCell::new(true), fail_unload: true, ..Fake::default() };
    assert!(service.reconcile(&failed, false).is_err());
    assert!(!enabled(&service.data).unwrap());
    assert!(!service.reconcile(&runner, false).unwrap());
}
#[test]
fn channels_are_separate_and_removed_installations_cannot_register() {
    let root = tempfile::tempdir().unwrap();
    let stable = service(root.path(), BuildChannel::Stable);
    let internal = service(root.path(), BuildChannel::Internal);
    assert_ne!(stable.label, internal.label);
    assert_ne!(stable.plist, internal.plist);
    save_preference(&stable.data, false, &stable.source_snapshot().unwrap()).unwrap();
    save_preference(&internal.data, true, &internal.source_snapshot().unwrap()).unwrap();
    assert!(!enabled(&stable.data).unwrap());
    assert!(enabled(&internal.data).unwrap());
    fs::remove_dir_all(root.path().join("Catch Internal.app")).unwrap();
    assert!(!installation_exists(&internal.helper));
    assert!(internal.reconcile(&Fake::default(), true).is_err());
}
#[test]
fn missing_and_broken_preferences_fail_closed_for_the_helper() {
    let root = tempfile::tempdir().unwrap();
    assert!(!enabled(root.path()).unwrap());
    fs::write(root.path().join(PREFERENCE), "broken").unwrap();
    assert!(enabled(root.path()).is_err());
}
#[test]
fn plist_is_one_shot_and_escapes_paths_without_shell_interpolation() {
    let plist =
        launchd::plist(Path::new("/Applications/A & 'B'.app/helper"), "test.archive", "test").unwrap();
    assert!(plist.contains("A &amp; &apos;B&apos;.app/helper"));
    assert!(plist.contains("<integer>21600</integer>"));
    assert!(plist.contains("<key>RunAtLoad</key><true/>"));
    assert!(!plist.contains("KeepAlive"));
    assert!(!plist.contains("/bin/sh"));
}

#[test]
fn failed_preference_writes_preserve_cached_and_saved_state() {
    for previous in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let service = service(root.path(), BuildChannel::Internal);
        save_preference(&service.data, previous, &service.source_snapshot().unwrap()).unwrap();
        // A directory where atomic_write needs its temporary file fails on every OS, even as root.
        fs::create_dir(service.data.join(PREFERENCE).with_extension("pending")).unwrap();
        let manager = manager(service);
        assert!(manager.set(!previous).is_err());
        assert_eq!(manager.settings().unwrap().enabled, previous);
        assert_eq!(enabled(&manager.service.as_ref().unwrap().data).unwrap(), previous);
    }
}

#[test]
fn mounted_images_and_translocated_bundles_cannot_register() {
    let root = tempfile::tempdir().unwrap();
    let service = service(&root.path().join("AppTranslocation"), BuildChannel::Internal);
    let runner = Fake::default();
    assert!(matches!(service.reconcile(&runner, true), Err(Problem::MoveToApplications)));
    assert!(matches!(service.observe(&runner, true), Err(Problem::MoveToApplications)));
    assert!(runner.calls.borrow().is_empty());
    assert!(!service.plist.exists());

    assert!(transient_installation(Path::new(
        "/Volumes/Catch/Catch.app/Contents/Resources/background/helper"
    )));
    assert!(transient_installation(Path::new(
        "/private/var/folders/a/AppTranslocation/b/d/Catch.app/helper"
    )));
    assert!(!transient_installation(Path::new(
        "/Applications/Catch.app/Contents/Resources/background/helper"
    )));
}

#[test]
fn desktop_refreshes_source_defaults_and_toggles_preserve_them() {
    let root = tempfile::tempdir().unwrap();
    let mut service = service(root.path(), BuildChannel::Internal);
    assert!(source_snapshot(&service.data).unwrap().is_none());
    service.sources.insert("codex".into(), "/Users/test/custom".into());
    service.refresh_sources(read_preference(&service.data).unwrap().as_ref()).unwrap();
    assert!(!enabled(&service.data).unwrap());
    assert_eq!(source_snapshot(&service.data).unwrap(), Some(service.source_snapshot().unwrap()));
    save_preference(&service.data, false, &service.source_snapshot().unwrap()).unwrap();
    assert_eq!(source_snapshot(&service.data).unwrap(), Some(service.source_snapshot().unwrap()));
    service.sources.insert("codex".into(), "/Users/test/new".into());
    service.refresh_sources(read_preference(&service.data).unwrap().as_ref()).unwrap();
    assert!(!enabled(&service.data).unwrap());
    assert_eq!(source_snapshot(&service.data).unwrap(), Some(service.source_snapshot().unwrap()));
}

#[test]
fn only_adapter_declared_paths_are_captured_from_the_desktop_environment() {
    let root = tempfile::tempdir().unwrap();
    let mut host = crate::test_support::host(root.path());
    host.vars.insert("CATCH_TEST_AGENT_HOME".into(), root.path().join("custom").into_os_string());
    host.vars.insert("UNRELATED_SECRET".into(), "do-not-persist".into());
    let adapter = catch_source::SourceAdapter {
        id: catch_domain::AgentId("test-agent".into()),
        name: "Test agent".into(),
        reader: Box::new(crate::test_support::Files(vec![], None)),
        parser: Box::new(crate::test_support::Prompts),
        resume: None,
        setup: crate::test_support::SETUP,
    };
    let service =
        Service::new(root.path(), &root.path().join("data"), &host, BuildChannel::Internal, &[adapter]);
    service.refresh_sources(read_preference(&service.data).unwrap().as_ref()).unwrap();
    assert_eq!(service.sources.get("test-agent").map(String::as_str), host.var("CATCH_TEST_AGENT_HOME"));
    let serialized = fs::read_to_string(service.data.join(PREFERENCE)).unwrap();
    assert!(!serialized.contains("UNRELATED_SECRET"));
    assert!(!serialized.contains("do-not-persist"));
}

#[test]
fn cancellation_after_empty_discovery_interrupts_the_pass() {
    let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let mut engine = crate::test_support::engine(data.path(), home.path());
    engine.archive_only();
    let result = engine.sync_until(|_| {}, || crate::sync_pass::Waiting::Shutdown).unwrap();
    assert!(matches!(result, crate::sync_pass::SyncPass::Interrupted { .. }));
    assert!(engine.reader().complete_reads().unwrap().is_empty());
}

#[test]
fn snapshot_refresh_failure_still_reports_the_saved_enabled_choice() {
    let root = tempfile::tempdir().unwrap();
    let mut service = service(root.path(), BuildChannel::Internal);
    save_preference(&service.data, true, &service.source_snapshot().unwrap()).unwrap();
    service.sources.insert("codex".into(), "/Users/test/new".into());
    fs::create_dir(service.data.join(PREFERENCE).with_extension("pending")).unwrap();
    let manager = manager(service);
    assert!(manager.initialize().is_err());
    let settings = manager.settings().unwrap();
    assert!(settings.problem.is_some());
    assert!(settings.enabled, "a failed refresh must not claim the still-enabled job is off");
}

#[test]
fn an_explicit_choice_repairs_malformed_preferences() {
    let root = tempfile::tempdir().unwrap();
    let service = service(root.path(), BuildChannel::Internal);
    fs::create_dir_all(&service.data).unwrap();
    fs::write(service.data.join(PREFERENCE), "broken").unwrap();
    let manager = manager(service);
    assert!(manager.settings().is_err());
    manager.set(false).unwrap();
    let service = manager.service.as_ref().unwrap();
    assert!(!enabled(&service.data).unwrap());
    assert_eq!(source_snapshot(&service.data).unwrap(), Some(service.source_snapshot().unwrap()));
}

#[test]
fn an_unclaimed_desktop_profile_never_mutates_background_settings() {
    let root = tempfile::tempdir().unwrap();
    let service = service(root.path(), BuildChannel::Internal);
    let resources = service.helper.parent().unwrap().parent().unwrap();
    let host = crate::test_support::host(root.path());
    let manager = Manager::start(resources, &service.data, &host, &[], None);
    assert!(!manager.settings().unwrap().available);
    assert!(!manager.set(true).unwrap().available);
    assert!(!service.data.join(PREFERENCE).exists());
    assert!(!service.plist.exists());
}

fn manager(service: Service) -> Manager {
    Manager {
        service: Some(service),
        runner: Mutex::new(Box::new(Fake::default())),
        initialized: OnceLock::from(()),
    }
}

#[test]
fn settings_observe_external_authorization_without_mutating_registration() {
    let root = tempfile::tempdir().unwrap();
    let service = service(root.path(), BuildChannel::Internal);
    let runner = Fake::default();
    save_preference(&service.data, true, &service.source_snapshot().unwrap()).unwrap();
    service.reconcile(&runner, true).unwrap();
    runner.calls.borrow_mut().clear();
    let before = fs::read(&service.plist).unwrap();
    let preference = fs::read(service.data.join(PREFERENCE)).unwrap();
    let manager = manager(service);
    for (status, registered) in [
        (launchd::Authorization::Enabled, true),
        (launchd::Authorization::RequiresApproval, false),
        (launchd::Authorization::Enabled, true),
    ] {
        *runner.authorization.borrow_mut() = status;
        let result = manager.observe(&runner).unwrap();
        assert!(result.enabled);
        assert_eq!(result.registered, registered);
        assert_eq!(result.problem.is_none(), registered);
    }
    assert!(runner.calls.borrow().is_empty());
    let service = manager.service.as_ref().unwrap();
    assert_eq!(fs::read(&service.plist).unwrap(), before);
    assert_eq!(fs::read(service.data.join(PREFERENCE)).unwrap(), preference);
}

#[test]
fn reconcile_does_not_replace_a_registration_denied_in_system_settings() {
    let root = tempfile::tempdir().unwrap();
    let service = service(root.path(), BuildChannel::Internal);
    let runner = Fake::default();
    service.reconcile(&runner, true).unwrap();
    runner.calls.borrow_mut().clear();
    *runner.authorization.borrow_mut() = launchd::Authorization::RequiresApproval;
    fs::write(&service.plist, "old installation").unwrap();
    assert!(service.reconcile(&runner, true).is_err());
    assert!(runner.calls.borrow().is_empty());
    assert_eq!(fs::read_to_string(&service.plist).unwrap(), "old installation");
}

#[test]
fn preference_read_retries_never_write_or_choose_opt_out() {
    let root = tempfile::tempdir().unwrap();
    let service = service(root.path(), BuildChannel::Internal);
    fs::create_dir_all(&service.data).unwrap();
    fs::write(service.data.join(PREFERENCE), "broken").unwrap();
    let manager = manager(service);
    for _ in 0..2 {
        assert!(manager.settings().is_err());
    }
    let service = manager.service.as_ref().unwrap();
    assert_eq!(fs::read_to_string(service.data.join(PREFERENCE)).unwrap(), "broken");
    assert!(!service.plist.exists());
}

#[test]
fn relative_source_snapshot_uses_captured_cwd_and_preserves_unsafe_components() {
    let root = tempfile::tempdir().unwrap();
    let mut service = service(root.path(), BuildChannel::Internal);
    service.cwd = Ok(root.path().join("work"));
    for path in [".codex-work", "link", "link/../source"] {
        service.sources.insert("codex".into(), path.into());
        service.refresh_sources(None).unwrap();
        let snapshot = source_snapshot(&service.data).unwrap().unwrap();
        assert_eq!(snapshot.directories["codex"], path);
        assert_eq!(snapshot.cwd, Some(root.path().join("work")));
    }
    service.cwd = Err(io::Error::other("cwd vanished"));
    let before = fs::read(service.data.join(PREFERENCE)).unwrap();
    assert!(service.refresh_sources(None).is_err());
    assert_eq!(fs::read(service.data.join(PREFERENCE)).unwrap(), before);
    let manager = manager(service);
    assert!(manager.set(true).is_err());
    manager.set(false).unwrap();
    assert!(!enabled(&manager.service.as_ref().unwrap().data).unwrap());
}

#[cfg(unix)]
#[test]
fn resolving_a_relative_snapshot_does_not_turn_symlinks_into_allowed_sources() {
    let root = tempfile::tempdir().unwrap();
    let home = root.path().canonicalize().unwrap();
    let mut service = service(&home, BuildChannel::Internal);
    fs::create_dir(home.join("source")).unwrap();
    fs::write(home.join("source/session.jsonl"), "{}\n").unwrap();
    std::os::unix::fs::symlink(home.join("source"), home.join("linked")).unwrap();
    service.cwd = Ok(home.clone());
    service.sources.insert("codex".into(), "linked".into());
    service.refresh_sources(None).unwrap();
    let snapshot = source_snapshot(&service.data).unwrap().unwrap();
    assert_eq!(snapshot.directories["codex"], "linked");
    let files =
        catch_source::files::SourceFiles::background(&home, snapshot.cwd.as_deref(), Arc::new(|| true));
    assert!(files.open(&Path::new(&snapshot.directories["codex"]).join("session.jsonl")).is_err());
    assert!(files.open(&home.join("source/session.jsonl")).is_ok());
}

#[test]
fn legacy_snapshots_require_desktop_refresh_and_cwd_changes_revoke_existing_reads() {
    let root = tempfile::tempdir().unwrap();
    let mut service = service(root.path(), BuildChannel::Internal);
    fs::create_dir_all(&service.data).unwrap();
    fs::write(service.data.join(PREFERENCE), r#"{"enabled":false,"sources":{"codex":"/old"}}"#).unwrap();
    assert!(source_snapshot(&service.data).unwrap().is_none());
    service.refresh_sources(read_preference(&service.data).unwrap().as_ref()).unwrap();
    assert!(!enabled(&service.data).unwrap());
    let json: serde_json::Value =
        serde_json::from_slice(&fs::read(service.data.join(PREFERENCE)).unwrap()).unwrap();
    assert!(json.get("sources").is_none(), "old helpers must stop rather than reuse an old absolute alias");
    let original = service.source_snapshot().unwrap();
    save_preference(&service.data, true, &original).unwrap();
    assert!(permits_sources(&service.data, &original).unwrap());
    service.cwd = Ok(root.path().join("other"));
    service.refresh_sources(read_preference(&service.data).unwrap().as_ref()).unwrap();
    assert!(!permits_sources(&service.data, &original).unwrap());
    let mut unsupported = service.source_snapshot().unwrap();
    unsupported.version = 99;
    save_preference(&service.data, true, &unsupported).unwrap();
    assert!(source_snapshot(&service.data).unwrap().is_none());
}

#[test]
fn manager_toggles_only_its_injected_job() {
    let root = tempfile::tempdir().unwrap();
    let manager = manager(service(root.path(), BuildChannel::Internal));
    manager.initialize().unwrap();
    manager.before_quit();
    assert!(!manager.settings().unwrap().enabled);
    assert!(!manager.settings().unwrap().registered);
    assert!(manager.set(true).unwrap().registered);
    assert!(manager.set(false).unwrap().problem.is_none());
    manager.before_quit();
    assert!(!manager.settings().unwrap().registered);
    assert!(manager.set(true).unwrap().registered);
    // Replace the runner to simulate a lost job with the same on-disk registration.
    *manager.runner.lock().unwrap() = Box::new(Fake::default());
    assert!(matches!(manager.settings().unwrap().problem, Some(Problem::NotLoaded)));
    manager.before_quit();
    assert!(manager.settings().unwrap().registered);
}

#[test]
fn quit_only_restores_an_authorized_missing_job_with_current_files() {
    let root = tempfile::tempdir().unwrap();
    let service = service(root.path(), BuildChannel::Internal);
    let runner = Fake::default();
    save_preference(&service.data, true, &service.source_snapshot().unwrap()).unwrap();
    service.reconcile(&runner, true).unwrap();
    let plist = fs::read(&service.plist).unwrap();
    runner.calls.borrow_mut().clear();
    *runner.loaded.borrow_mut() = false;
    for status in [
        launchd::Authorization::RequiresApproval,
        launchd::Authorization::NotFound,
        launchd::Authorization::NotRegistered,
    ] {
        *runner.authorization.borrow_mut() = status;
        service.restore_missing(&runner).unwrap();
    }
    *runner.authorization.borrow_mut() = launchd::Authorization::Enabled;
    fs::write(&service.plist, "outdated").unwrap();
    service.restore_missing(&runner).unwrap();
    assert_eq!(fs::read(&service.plist).unwrap(), b"outdated");
    fs::write(&service.plist, &plist).unwrap();
    let mut snapshot = service.source_snapshot().unwrap();
    snapshot.version += 1;
    save_preference(&service.data, true, &snapshot).unwrap();
    service.restore_missing(&runner).unwrap();
    save_preference(&service.data, false, &service.source_snapshot().unwrap()).unwrap();
    service.restore_missing(&runner).unwrap();
    save_preference(&service.data, true, &service.source_snapshot().unwrap()).unwrap();
    assert!(matches!(service.observe(&runner, true), Err(Problem::NotLoaded)));
    assert!(runner.calls.borrow().is_empty());
    service.restore_missing(&runner).unwrap();
    service.restore_missing(&runner).unwrap();
    assert_eq!(*runner.calls.borrow(), ["load"]);
}
