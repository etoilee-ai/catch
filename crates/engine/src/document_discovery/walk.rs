//! Filesystem work is confined to a root worker. Paused state contains only paths, never handles.
use std::collections::VecDeque;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use super::SLICE;
use catch_store::{DOCUMENT_WINDOW_MARGIN, DocumentSession};

const MAX_DEPTH: usize = 6;
const MAX_ENTRIES: usize = 10_000;

#[derive(Debug)]
pub(super) struct Walk {
    root: PathBuf,
    pending: VecDeque<(PathBuf, usize)>,
    entries: usize,
}

impl Walk {
    pub(super) fn new(root: PathBuf) -> Self {
        Self { pending: VecDeque::from([(root.clone(), 0)]), root, entries: 0 }
    }
}

pub(super) struct Batch {
    pub walk: Option<Walk>,
    pub found: Vec<(DocumentSession, PathBuf, i64)>,
}

pub(super) fn scan(
    mut walk: Walk,
    windows: &[DocumentSession],
    allowed: &impl Fn(&Path) -> bool,
    instructions: &[&str],
) -> Batch {
    let started = Instant::now();
    let mut found = Vec::new();
    if !admitted(&walk.root, allowed) {
        return Batch { walk: None, found };
    }
    let Ok(root_meta) = fs::metadata(&walk.root) else { return Batch { walk: None, found } };
    let mut first = true;
    while !walk.pending.is_empty() && found.len() < 256 && (first || started.elapsed() < SLICE) {
        // Admission can consume the slice on a slow mount. A successful batch must still advance.
        first = false;
        let (path, depth) = walk.pending.pop_front().expect("queued path");
        if !allowed(&path) {
            continue;
        }
        let meta = if path == walk.root { Ok(root_meta.clone()) } else { fs::symlink_metadata(&path) };
        let Ok(meta) = meta else { continue };
        if meta.is_dir()
            && depth <= MAX_DEPTH
            && same_volume(&root_meta, &meta)
            && (path == walk.root || !excluded_directory(path.file_name().unwrap_or_default()))
            && walk.entries < MAX_ENTRIES
            && let Ok(entries) = fs::read_dir(&path)
        {
            // Snapshot one bounded directory before yielding. This may outlast the target slice,
            // but sync never waits beyond its own deadline and no directory handle crosses a batch.
            for entry in entries.take(MAX_ENTRIES - walk.entries) {
                walk.entries += 1;
                if let Ok(entry) = entry
                    && let Ok(kind) = entry.file_type()
                    && (kind.is_dir() || kind.is_file() && is_document(&entry.path()))
                {
                    walk.pending.push_back((entry.path(), depth + 1));
                }
            }
        } else if meta.is_file()
            && is_document(&path)
            && catch_query::artifact::artifact_kind(&path, &walk.root, instructions).is_some()
            && let Some((session, at)) = windows
                .iter()
                .filter_map(|s| observed_at(&meta, s).map(|at| (s, at)))
                .min_by_key(|(s, at)| (std::cmp::Reverse(*at), s.last.abs_diff(*at), &s.agent, &s.session_id))
        {
            found.push((session.clone(), path, at));
        }
    }
    Batch { walk: (!walk.pending.is_empty()).then_some(walk), found }
}

fn excluded_directory(name: &std::ffi::OsStr) -> bool {
    catch_query::artifact::excluded_directory(name)
        || ["node_modules", "vendor", "bower_components", "venv", "__pycache__", "site-packages"]
            .contains(&name.to_string_lossy().as_ref())
}

fn same_volume(root: &fs::Metadata, entry: &fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        root.dev() == entry.dev()
    }
    #[cfg(not(unix))]
    {
        let _ = (root, entry);
        true
    }
}

fn is_document(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ["pdf", "docx", "xlsx", "pptx"].iter().any(|x| ext.eq_ignore_ascii_case(x)))
}

fn millis(time: SystemTime) -> Option<i64> {
    i64::try_from(time.duration_since(UNIX_EPOCH).ok()?.as_millis()).ok()
}

fn observed_at(meta: &fs::Metadata, session: &DocumentSession) -> Option<i64> {
    [meta.modified(), meta.created()]
        .into_iter()
        .filter_map(Result::ok)
        .filter_map(millis)
        .filter(|at| {
            *at >= session.first.saturating_sub(DOCUMENT_WINDOW_MARGIN)
                && *at <= session.last.saturating_add(DOCUMENT_WINDOW_MARGIN)
        })
        .max()
}

/// Check each link target before traversing it, including ancestors of a recorded cwd. Calling
/// canonicalize first can itself enter a macOS protected folder and trigger a permission prompt.
fn admitted(path: &Path, allowed: &impl Fn(&Path) -> bool) -> bool {
    fn resolve(path: &Path, allowed: &impl Fn(&Path) -> bool, links: &mut usize) -> Option<PathBuf> {
        if !path.is_absolute() || !allowed(path) {
            return None;
        }
        let mut resolved = PathBuf::new();
        for part in path.components() {
            match part {
                Component::ParentDir => {
                    resolved.pop();
                }
                Component::CurDir => {}
                _ => resolved.push(part),
            }
            if !allowed(&resolved) {
                return None;
            }
            let meta = fs::symlink_metadata(&resolved).ok()?;
            if meta.is_symlink() {
                *links += 1;
                if *links > 40 {
                    return None;
                }
                let link = fs::read_link(&resolved).ok()?;
                let target = if link.is_absolute() { link } else { resolved.parent()?.join(link) };
                resolved = resolve(&target, allowed, links)?;
            }
        }
        Some(resolved)
    }
    resolve(path, allowed, &mut 0).is_some()
}
