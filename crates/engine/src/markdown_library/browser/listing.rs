//! A bounded cache of parsed listing data; filesystem presence and access checks stay live.
use super::super::{Library, MANIFEST, Result};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::SystemTime,
};

pub(super) struct Listing {
    pub(super) library: Library,
    pub(super) by_folder: BTreeMap<PathBuf, Vec<String>>,
}

#[derive(PartialEq)]
struct Version {
    modified: SystemTime,
    created: Option<SystemTime>,
    len: u64,
    #[cfg(unix)]
    identity: (u64, u64, i64, i64),
}

impl Version {
    fn of(meta: &fs::Metadata) -> Option<Self> {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        Some(Self {
            modified: meta.modified().ok()?,
            created: meta.created().ok(),
            len: meta.len(),
            #[cfg(unix)]
            identity: (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec()),
        })
    }
}

struct Cached {
    data: PathBuf,
    version: Option<Version>,
    bytes: Vec<u8>,
    listing: Arc<Listing>,
}

// The desktop serves one profile. Keeping only the latest snapshot also bounds tests and callers
// that switch profiles, without retaining the contents of every profile the process has opened.
static CACHE: Mutex<Cache> = Mutex::new(Cache(None));

struct Cache(Option<Cached>);

pub(super) fn read(data: &Path) -> Result<Arc<Listing>> {
    CACHE.lock().unwrap_or_else(std::sync::PoisonError::into_inner).read(data)
}

/// Authorization needs the current registration even after a same-size replacement
/// with matching timestamps. Only reuse parsing when the bytes still match.
pub(super) fn verified(data: &Path) -> Result<Arc<Listing>> {
    CACHE.lock().unwrap_or_else(std::sync::PoisonError::into_inner).read_manifest(data)
}

impl Cache {
    fn read(&mut self, data: &Path) -> Result<Arc<Listing>> {
        let version = Version::of(&fs::metadata(data.join(MANIFEST))?);
        if version.is_some()
            && let Some(cached) = self.0.as_ref()
            && cached.data == data
            && cached.version == version
        {
            return Ok(Arc::clone(&cached.listing));
        }
        self.read_manifest(data)
    }

    fn read_manifest(&mut self, data: &Path) -> Result<Arc<Listing>> {
        let mut file = fs::File::open(data.join(MANIFEST))?;
        let version = Version::of(&file.metadata()?);
        let mut bytes = Vec::new();
        std::io::Read::read_to_end(&mut file, &mut bytes)?;
        if let Some(cached) = &mut self.0
            && cached.data == data
            && cached.bytes == bytes
        {
            cached.version = version;
            return Ok(Arc::clone(&cached.listing));
        }
        let library: Library = serde_json::from_slice(&bytes).map_err(std::io::Error::other)?;
        let mut by_folder = BTreeMap::<PathBuf, Vec<String>>::new();
        for (id, entry) in &library.entries {
            if let Some(parent) = entry.relative.parent() {
                by_folder.entry(parent.to_owned()).or_default().push(id.clone());
            }
        }
        let listing = Arc::new(Listing { library, by_folder });
        self.0 = Some(Cached { data: data.to_owned(), version, bytes, listing: Arc::clone(&listing) });
        Ok(listing)
    }
}

#[cfg(test)]
mod tests;
