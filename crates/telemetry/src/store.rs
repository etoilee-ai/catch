//! The two random identifiers and the two switches, kept beside the outbox. Each identifier is
//! created on first use and belongs to one stream only (ADR-0009 §2).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};

use crate::Kind;

pub(crate) struct Identities {
    dir: PathBuf,
    /// Held while an identifier is read or created after its switch is checked, and while a switch
    /// is stored off with its identifier forgotten, so no identifier is created for a stream being
    /// turned off. Only file access happens under it, never a network request.
    lock: Mutex<()>,
}

/// What the user chose in settings. A missing or unreadable file means the defaults: both off (ADR-0009 §3).
#[derive(Clone, Copy, Default, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Switches {
    pub(crate) diagnostics: bool,
    pub(crate) usage: bool,
}

impl Switches {
    pub(crate) fn get(self, kind: Kind) -> bool {
        match kind {
            Kind::Usage => self.usage,
            Kind::Error => self.diagnostics,
        }
    }
}

impl Identities {
    pub(crate) fn new(dir: &Path) -> Self {
        Self { dir: dir.to_owned(), lock: Mutex::new(()) }
    }

    fn guard(&self) -> MutexGuard<'_, ()> {
        // The lock guards no data of its own, so one a panic left poisoned is still usable.
        self.lock.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The switches and, while diagnostics are on, its identifier, read together.
    pub(crate) fn shown(&self) -> std::io::Result<(Switches, Option<String>)> {
        let _guard = self.guard();
        let switches = self.switches()?;
        Ok((switches, switches.diagnostics.then(|| self.id(Kind::Error)).flatten()))
    }

    /// The stream's identifier, or `None` while it is off.
    pub(crate) fn id_if_enabled(&self, kind: Kind) -> Option<String> {
        let _guard = self.guard();
        self.enabled(kind).then(|| self.id(kind)).flatten()
    }

    /// One snapshot decides both what to withdraw and which other preference to retain.
    pub(crate) fn store(
        &self,
        kind: Kind,
        on: bool,
        clear: impl FnOnce() -> std::io::Result<()>,
    ) -> std::io::Result<()> {
        let _guard = self.guard();
        let switches = self.switches()?;
        if !on || !switches.get(kind) {
            clear()?;
            self.forget(kind)?;
        }
        self.set(switches, kind, on)
    }

    pub(crate) fn switches(&self) -> std::io::Result<Switches> {
        match fs::read(self.dir.join("switches.json")) {
            Ok(bytes) => Ok(serde_json::from_slice(&bytes).unwrap_or_default()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Switches::default()),
            Err(e) => Err(e),
        }
    }

    pub(crate) fn enabled(&self, kind: Kind) -> bool {
        self.switches().is_ok_and(|s| s.get(kind))
    }

    fn set(&self, mut switches: Switches, kind: Kind, on: bool) -> std::io::Result<()> {
        match kind {
            Kind::Usage => switches.usage = on,
            Kind::Error => switches.diagnostics = on,
        }
        fs::create_dir_all(&self.dir)?;
        let path = self.dir.join("switches.json");
        let partial = path.with_extension("json.partial");
        fs::write(&partial, serde_json::to_vec(&switches).map_err(std::io::Error::other)?)?;
        fs::rename(partial, path)
    }

    /// Forgets a stream's identifier, so turning it on again starts under a new one (ADR-0009 §2).
    pub(crate) fn forget(&self, kind: Kind) -> std::io::Result<()> {
        match fs::remove_file(self.id_path(kind)) {
            Err(err) if err.kind() != std::io::ErrorKind::NotFound => Err(err),
            _ => Ok(()),
        }
    }

    /// Notes that an in-app update from `version` is about to install.
    pub(crate) fn start_update(&self, version: &str) -> std::io::Result<()> {
        fs::create_dir_all(&self.dir)?;
        fs::write(self.dir.join("update_from"), version)
    }

    /// The version an in-app update started from, which it then forgets; `None` when none was.
    pub(crate) fn take_update(&self) -> Option<String> {
        let path = self.dir.join("update_from");
        let from = fs::read_to_string(&path).ok()?;
        let _ = fs::remove_file(path);
        Some(from)
    }

    fn id_path(&self, kind: Kind) -> PathBuf {
        self.dir.join(match kind {
            Kind::Usage => "anon_id",
            Kind::Error => "install_id",
        })
    }

    /// The stream's identifier, created when first needed. `None` when it can be neither read nor
    /// stored: sending under an identifier that changes on every launch would count one install
    /// many times.
    fn id(&self, kind: Kind) -> Option<String> {
        let path = self.id_path(kind);
        if let Ok(stored) = fs::read_to_string(&path)
            && let Ok(id) = uuid::Uuid::parse_str(stored.trim())
        {
            return Some(id.to_string());
        }
        let id = uuid::Uuid::new_v4().to_string();
        fs::create_dir_all(&self.dir).ok()?;
        fs::write(&path, &id).ok()?;
        Some(id)
    }
}
