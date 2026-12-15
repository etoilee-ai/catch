//! Process-owned, bounded original-source projections. Database metadata is never cached here.
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, Weak};

use catch_source::JsonlSnapshot;

use super::{cached_file::CachedFile, entries::Entries, projection::Projection, source::ReadError};

const CACHE_BUDGET: usize = 128 * 1024 * 1024;
const MAX_SCOPES: usize = 4096;

type FileKey = (String, i64);
type FileLock = Arc<Mutex<()>>;

#[derive(Hash, PartialEq, Eq, Clone)]
struct Key {
    file: FileKey,
    path: String,
    version: i64,
    session: String,
    branch: Option<String>,
}

struct Value {
    file: Arc<CachedFile>,
    bytes: usize,
    used: u64,
}

#[derive(Default)]
struct Registry {
    locks: HashMap<FileKey, Weak<Mutex<()>>>,
    values: HashMap<Key, Value>,
    clock: u64,
    bytes: usize,
}

/// Share one cache across browsing, native-chat baselines and file-reference reads.
pub struct HistoryCache {
    registry: Mutex<Registry>,
    budget: usize,
}

impl Default for HistoryCache {
    fn default() -> Self {
        Self { registry: Mutex::default(), budget: CACHE_BUDGET }
    }
}

impl HistoryCache {
    pub(super) fn original(&self, projection: &Projection<'_>) -> Result<Entries, ReadError> {
        let key = Key {
            file: (projection.adapter.id.as_str().into(), projection.file.id),
            path: projection.file.path.clone(),
            version: projection.file.version,
            session: projection.session_id.into(),
            branch: projection.branch.map(|branch| branch.origin.id.clone()),
        };
        let lock = self.file_lock(&key.file);
        let _guard = lock.lock().expect("history file lock");
        let path = projection.adapter.reader.source_path(Path::new(&key.path))?;
        let snapshot = JsonlSnapshot::open(&path)?;
        let cached = self.get(&key);
        if let Some(cached) = &cached
            && cached.identity == snapshot.identity
        {
            return Ok(cached.entries());
        }
        let parsed = match CachedFile::read(projection, snapshot, cached.as_deref()) {
            Ok(parsed) => Arc::new(parsed),
            Err(error) => {
                self.remove(&key);
                return Err(error);
            }
        };
        let entries = parsed.entries();
        if entries.bytes > super::FILE_BUDGET {
            self.remove(&key);
            return Err(ReadError::Limit);
        }
        self.insert(key, parsed);
        Ok(entries)
    }

    fn file_lock(&self, key: &FileKey) -> FileLock {
        let mut registry = self.registry.lock().expect("history cache lock");
        // Weak locks outlive neither their active readers nor waiters; eviction cannot split a lock.
        registry.locks.retain(|_, lock| lock.strong_count() > 0);
        if let Some(lock) = registry.locks.get(key).and_then(Weak::upgrade) {
            return lock;
        }
        let lock = Arc::new(Mutex::new(()));
        registry.locks.insert(key.clone(), Arc::downgrade(&lock));
        lock
    }

    fn get(&self, key: &Key) -> Option<Arc<CachedFile>> {
        let mut registry = self.registry.lock().expect("history cache lock");
        registry.clock += 1;
        let used = registry.clock;
        let value = registry.values.get_mut(key)?;
        value.used = used;
        Some(value.file.clone())
    }

    fn remove(&self, key: &Key) {
        let mut registry = self.registry.lock().expect("history cache lock");
        if let Some(value) = registry.values.remove(key) {
            registry.bytes -= value.bytes;
        }
    }

    fn insert(&self, key: Key, file: Arc<CachedFile>) {
        let bytes = file.bytes()
            + key.path.capacity()
            + key.session.capacity()
            + key.file.0.capacity()
            + key.branch.as_ref().map_or(0, String::capacity)
            + 2 * std::mem::size_of::<(Key, Value)>()
            + 64;
        let mut registry = self.registry.lock().expect("history cache lock");
        if let Some(old) = registry.values.remove(&key) {
            registry.bytes -= old.bytes;
        }
        if bytes > self.budget {
            return;
        }
        while registry.bytes + bytes > self.budget || registry.values.len() >= MAX_SCOPES {
            let Some(oldest) =
                registry.values.iter().min_by_key(|(_, value)| value.used).map(|(key, _)| key.clone())
            else {
                break;
            };
            let old = registry.values.remove(&oldest).expect("oldest cache entry");
            registry.bytes -= old.bytes;
        }
        registry.clock += 1;
        let used = registry.clock;
        registry.bytes += bytes;
        registry.values.insert(key, Value { file, bytes, used });
    }
}

#[cfg(test)]
mod tests;
