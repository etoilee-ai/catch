//! Per-user scheduled collection. The desktop owns the desired-state sidecar independently of
//! the database writer, so disabling collection also works while a helper owns the database.

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use catch_domain::{BuildChannel, HostEnv, SystemText};
use serde::{Deserialize, Serialize};

mod launchd;
pub use launchd::open_login_items;
#[cfg(test)]
mod tests;

pub const HELPER: &str = "catch-background-sync";
const PREFERENCE: &str = "background-archive.json";

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct BackgroundArchiveSettings {
    pub available: bool,
    pub enabled: bool,
    pub registered: bool,
    pub problem: Option<BackgroundArchiveProblem>,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BackgroundArchiveProblem {
    RequiresApproval,
    NotLoaded,
    RegistrationOutdated,
    MoveToApplications,
    Failed { detail: SystemText },
}

use BackgroundArchiveProblem as Problem;

impl From<io::Error> for Problem {
    fn from(error: io::Error) -> Self {
        Self::Failed { detail: SystemText::of(&error) }
    }
}

#[derive(Serialize, Deserialize)]
struct Preference {
    enabled: bool,
    #[serde(default)]
    source_snapshot: Option<SourceSnapshot>,
}

/// Logical paths stay identical to foreground archive keys; cwd is only an IO resolution base.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceSnapshot {
    pub version: u32,
    pub directories: BTreeMap<String, String>,
    pub cwd: Option<PathBuf>,
}

/// Only an explicit preference enables collection. A stale helper must never initialize a
/// removed profile or silently resume after its configuration is lost.
pub fn enabled(data: &Path) -> io::Result<bool> {
    read_preference(data).map(|value| value.is_some_and(|value| value.enabled))
}

/// The desktop's environment/default locations, before the database's explicit overrides.
/// Missing snapshots fail closed instead of letting launchd choose different sources.
pub fn source_snapshot(data: &Path) -> io::Result<Option<SourceSnapshot>> {
    read_preference(data)
        .map(|value| value.and_then(|value| value.source_snapshot).filter(|snapshot| snapshot.version == 1))
}

/// A running helper stops if the desktop disables it or changes any source resolution context.
pub fn permits_sources(data: &Path, sources: &SourceSnapshot) -> io::Result<bool> {
    read_preference(data).map(|value| {
        value.is_some_and(|value| value.enabled && value.source_snapshot.as_ref() == Some(sources))
    })
}

fn read_preference(data: &Path) -> io::Result<Option<Preference>> {
    match fs::read(data.join(PREFERENCE)) {
        Ok(bytes) => serde_json::from_slice(&bytes).map(Some).map_err(io::Error::other),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn save_preference(data: &Path, enabled: bool, snapshot: &SourceSnapshot) -> io::Result<()> {
    fs::create_dir_all(data)?;
    let source_snapshot = Some(snapshot.clone());
    atomic_write(&data.join(PREFERENCE), &serde_json::to_vec(&Preference { enabled, source_snapshot })?)
}

fn atomic_write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    use std::io::Write;
    let temporary = path.with_extension("pending");
    let mut file = fs::File::create(&temporary)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    fs::rename(temporary, path)
}

/// Installed resources only: development and explicitly overridden data profiles do not register
/// a login task. Its label, preference and executable all belong to one build channel.
struct Service {
    helper: PathBuf,
    data: PathBuf,
    plist: PathBuf,
    label: String,
    identifier: &'static str,
    sources: BTreeMap<String, String>,
    cwd: io::Result<PathBuf>,
}

impl Service {
    fn new(
        resources: &Path,
        data: &Path,
        host: &HostEnv,
        channel: BuildChannel,
        adapters: &[catch_source::SourceAdapter],
    ) -> Self {
        let label = format!("{}.archive", channel.identifier());
        Self {
            helper: resources.join("background").join(HELPER),
            data: data.to_path_buf(),
            plist: host.home.join("Library/LaunchAgents").join(format!("{label}.plist")),
            label,
            identifier: channel.identifier(),
            cwd: std::env::current_dir(),
            sources: adapters
                .iter()
                .map(|adapter| {
                    (
                        adapter.id.as_str().to_owned(),
                        adapter.setup.config_path(host).to_string_lossy().into_owned(),
                    )
                })
                .collect(),
        }
    }

    fn source_snapshot(&self) -> io::Result<SourceSnapshot> {
        let cwd = self.cwd.as_ref().ok().filter(|path| path.is_absolute()).cloned();
        if cwd.is_none() && self.sources.values().any(|path| Path::new(path).is_relative()) {
            return Err(io::Error::other("the desktop working directory is unavailable"));
        }
        Ok(SourceSnapshot { version: 1, directories: self.sources.clone(), cwd })
    }

    fn refresh_sources(&self, saved: Option<&Preference>) -> io::Result<()> {
        let sources = self.source_snapshot()?;
        if saved.and_then(|value| value.source_snapshot.as_ref()) != Some(&sources) {
            save_preference(&self.data, saved.is_some_and(|value| value.enabled), &sources)?;
        }
        Ok(())
    }

    fn validate_installation(&self) -> Result<(), Problem> {
        if transient_installation(&fs::canonicalize(&self.helper)?) {
            return Err(Problem::MoveToApplications);
        }
        if !installation_exists(&self.helper) {
            return Err(io::Error::new(
                io::ErrorKind::NotFound,
                "the installed background collector is missing",
            )
            .into());
        }
        Ok(())
    }

    fn existing_plist(&self) -> io::Result<Option<Vec<u8>>> {
        match fs::read(&self.plist) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn observe(&self, runner: &dyn launchd::Runner, desired: bool) -> Result<bool, Problem> {
        let loaded = runner.loaded(&self.label)?;
        let existing = self.existing_plist()?;
        if !desired {
            return if loaded || existing.is_some() {
                Err(io::Error::other("the disabled background task still needs cleanup").into())
            } else {
                Ok(false)
            };
        }
        self.validate_installation()?;
        let Some(existing) = existing else { return Err(Problem::RegistrationOutdated) };
        match runner.authorization(&self.plist)? {
            launchd::Authorization::RequiresApproval => return Err(Problem::RequiresApproval),
            launchd::Authorization::NotFound | launchd::Authorization::NotRegistered => {
                return Err(Problem::RegistrationOutdated);
            }
            launchd::Authorization::Enabled => {}
        }
        if existing != launchd::plist(&self.helper, &self.label, self.identifier)?.as_bytes() {
            return Err(Problem::RegistrationOutdated);
        }
        if !loaded {
            return Err(Problem::NotLoaded);
        }
        Ok(true)
    }

    fn restore_missing(&self, runner: &dyn launchd::Runner) -> Result<(), Problem> {
        let Some(saved) = read_preference(&self.data)? else { return Ok(()) };
        if !saved.enabled || saved.source_snapshot != Some(self.source_snapshot()?) {
            return Ok(());
        }
        match self.observe(runner, true) {
            Err(Problem::NotLoaded) => {
                runner.load(&self.plist)?;
                self.observe(runner, true)?;
            }
            Err(error @ Problem::Failed { .. }) => return Err(error),
            _ => {}
        }
        Ok(())
    }

    fn reconcile(&self, runner: &dyn launchd::Runner, desired: bool) -> Result<bool, Problem> {
        let loaded = runner.loaded(&self.label)?;
        if !desired {
            if loaded {
                runner.unload(&self.label)?;
            }
            match fs::remove_file(&self.plist) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
            return Ok(false);
        }
        self.validate_installation()?;
        let expected = launchd::plist(&self.helper, &self.label, self.identifier)?;
        let existing = self.existing_plist()?;
        let unchanged = existing.as_deref() == Some(expected.as_bytes());
        if existing.is_some() {
            // A Catch preference never overrides a denial in System Settings.
            let status = runner.authorization(&self.plist)?;
            if status == launchd::Authorization::RequiresApproval {
                return Err(Problem::RequiresApproval);
            }
            if loaded && unchanged {
                return match status {
                    launchd::Authorization::Enabled => Ok(true),
                    _ => Err(Problem::RegistrationOutdated),
                };
            }
        }
        if loaded {
            runner.unload(&self.label)?;
        }
        if !unchanged {
            fs::create_dir_all(self.plist.parent().expect("LaunchAgents has a parent"))?;
            atomic_write(&self.plist, expected.as_bytes())?;
        }
        // Never `enable`: a denial in System Settings remains the user's decision.
        runner.load(&self.plist)?;
        self.observe(runner, true)
    }
}

/// No copied helper survives deleting the app. Also checked by an already running helper before
/// taking the writer; launchd's absolute bundle path cannot start it once the bundle is gone.
pub fn installation_exists(helper: &Path) -> bool {
    let Some(resources) = helper.parent().and_then(Path::parent) else { return false };
    let Some(contents) = resources.parent() else { return false };
    let Some(app) = contents.parent() else { return false };
    resources.file_name().is_some_and(|name| name == "Resources")
        && contents.file_name().is_some_and(|name| name == "Contents")
        && app.extension().is_some_and(|extension| extension == "app")
        && contents.join("Info.plist").is_file()
        && executable(helper)
}

fn transient_installation(helper: &Path) -> bool {
    helper.starts_with("/Volumes") || helper.components().any(|part| part.as_os_str() == "AppTranslocation")
}

pub struct Manager {
    service: Option<Service>,
    runner: Mutex<Box<dyn launchd::Runner + Send>>,
    initialized: OnceLock<()>,
}

impl Manager {
    /// The engine owns this short-lived reconciliation worker; it leaves no resident scheduler.
    pub fn start(
        resources: &Path,
        data: &Path,
        host: &HostEnv,
        adapters: &[catch_source::SourceAdapter],
        instance: Option<&crate::instance::Instance>,
    ) -> Arc<Self> {
        let service = Service::new(resources, data, host, BuildChannel::current(), adapters);
        let available = instance.is_some()
            && !catch_source::TEST_ISOLATION_ENABLED
            && launchd::supported()
            && host.var_os("CATCH_DATA_DIR").is_none()
            && installation_exists(&service.helper);
        let manager = Arc::new(Self {
            service: available.then_some(service),
            runner: Mutex::new(Box::new(launchd::System)),
            initialized: OnceLock::new(),
        });
        let worker = Arc::clone(&manager);
        std::thread::spawn(move || {
            if worker.initialize().is_err() {
                crate::runtime_log::record(crate::runtime_log::Event::BackgroundSetupFailed);
            }
            let _ = worker.initialized.set(());
        });
        manager
    }

    fn initialize(&self) -> Result<(), Problem> {
        let runner = self.runner.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let Some(service) = &self.service else { return Ok(()) };
        let saved = read_preference(&service.data)?;
        let Some(desired) = saved.as_ref().map(|value| value.enabled) else { return Ok(()) };
        service.refresh_sources(saved.as_ref())?;
        service.reconcile(runner.as_ref(), desired)?;
        Ok(())
    }

    /// One chance to restore a missing schedule before handing collection to launchd.
    /// A concurrent explicit change owns the registration and must not be undone.
    pub fn before_quit(&self) {
        let Some(service) = &self.service else { return };
        let Ok(runner) = self.runner.try_lock() else { return };
        if self.initialized.get().is_some() && service.restore_missing(runner.as_ref()).is_err() {
            crate::runtime_log::record(crate::runtime_log::Event::BackgroundSetupFailed);
        }
    }

    pub fn settings(&self) -> io::Result<BackgroundArchiveSettings> {
        self.initialized.wait();
        let runner = self.runner.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        self.observe(runner.as_ref())
    }

    fn observe(&self, runner: &dyn launchd::Runner) -> io::Result<BackgroundArchiveSettings> {
        let mut settings = BackgroundArchiveSettings {
            available: self.service.is_some(),
            enabled: false,
            registered: false,
            problem: None,
        };
        let Some(service) = &self.service else { return Ok(settings) };
        let saved = read_preference(&service.data)?;
        settings.enabled = saved.as_ref().is_some_and(|value| value.enabled);
        if settings.enabled {
            match service.source_snapshot() {
                Ok(sources)
                    if saved.as_ref().and_then(|value| value.source_snapshot.as_ref()) == Some(&sources) => {}
                Ok(_) => settings.problem = Some(Problem::RegistrationOutdated),
                Err(error) => settings.problem = Some(error.into()),
            }
        }
        match service.observe(runner, settings.enabled) {
            Ok(registered) => settings.registered = registered,
            Err(error) => {
                settings.problem.get_or_insert(error);
            }
        }
        Ok(settings)
    }

    /// Only an explicit choice writes preferences and reconciles the system registration.
    pub fn set(&self, enabled: bool) -> io::Result<BackgroundArchiveSettings> {
        self.initialized.wait();
        let runner = self.runner.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(service) = &self.service {
            let sources = service.source_snapshot().or_else(|error| {
                if enabled {
                    return Err(error);
                }
                // Opt-out must remain possible even if the desktop cwd has vanished.
                Ok(read_preference(&service.data)
                    .ok()
                    .flatten()
                    .and_then(|value| value.source_snapshot)
                    .unwrap_or_else(|| SourceSnapshot {
                        version: 1,
                        directories: BTreeMap::new(),
                        cwd: None,
                    }))
            })?;
            save_preference(&service.data, enabled, &sources)?;
            let result = service.reconcile(runner.as_ref(), enabled);
            let mut settings = self.observe(runner.as_ref())?;
            if let Err(error) = result {
                settings.problem = Some(error);
            }
            return Ok(settings);
        }
        self.observe(runner.as_ref())
    }
}

fn executable(path: &Path) -> bool {
    let Ok(metadata) = fs::metadata(path) else { return false };
    if !metadata.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}
