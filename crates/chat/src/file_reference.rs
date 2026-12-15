//! Conversation-scoped current-file previews; this capability does not widen file reveal.
mod discovery;
mod markdown;
mod preview;
mod temporary;
#[cfg(test)]
mod tests;

use crate::{ChatError, Chats};
use catch_domain::{
    ChatEntry, ChatFileIssue, ChatFilePreview, ChatFileReferenceKind, ChatFileScope, ChatHistory, ChatKind,
};
use catch_query::history::HistoryError;
use catch_source::SourceAdapter;
use catch_store::Reader;
use std::path::{Component, Path, PathBuf};

#[derive(Clone, Copy)]
struct ReferenceSources<'a> {
    reader: &'a Reader,
    adapters: &'a [SourceAdapter],
}

impl Chats {
    /// Proves the reference belongs to this recorded branch or live runtime before reading it.
    pub fn preview_reference(
        &self,
        adapters: &[SourceAdapter],
        reader: &Reader,
        scope: &ChatFileScope,
        entry_id: &str,
        target: &str,
        kind: ChatFileReferenceKind,
    ) -> Result<ChatFilePreview, ChatError> {
        self.preview_reference_with_history(
            ReferenceSources { reader, adapters },
            scope,
            entry_id,
            target,
            kind,
            || {
                self.history_cache
                    .read_scoped(
                        adapters,
                        reader,
                        &scope.agent,
                        &scope.session_id,
                        scope.branch_id.as_deref(),
                    )
                    .map_err(|error| match error {
                        HistoryError::Store(error) => ChatError::Store(error),
                        HistoryError::Unavailable(_) => ChatFileIssue::HistoryUnavailable.into(),
                    })
            },
        )
    }

    fn preview_reference_with_history(
        &self,
        sources: ReferenceSources<'_>,
        scope: &ChatFileScope,
        entry_id: &str,
        target: &str,
        kind: ChatFileReferenceKind,
        history: impl FnOnce() -> Result<ChatHistory, ChatError>,
    ) -> Result<ChatFilePreview, ChatError> {
        let work = self.shutdown.admit()?;
        let result = self.preview_reference_inner(sources, scope, entry_id, target, kind, history);
        if !matches!(result, Err(ChatError::Shutdown(catch_domain::shutdown::ShutdownError::Unconfirmed))) {
            work.confirm();
        }
        result
    }

    fn preview_reference_inner(
        &self,
        sources: ReferenceSources<'_>,
        scope: &ChatFileScope,
        entry_id: &str,
        target: &str,
        kind: ChatFileReferenceKind,
        history: impl FnOnce() -> Result<ChatHistory, ChatError>,
    ) -> Result<ChatFilePreview, ChatError> {
        let ReferenceSources { reader, adapters } = sources;
        if scope.runtime_id.is_some() && scope.branch_id.is_some() {
            return Err(ChatFileIssue::ScopeChanged.into());
        }
        if reader.exclusion(&scope.agent, Some(&scope.session_id), None)?.is_some() {
            return Err(ChatFileIssue::ExcludedConversation.into());
        }
        let (cwd, entries) = self.reference_entries(scope, history)?;
        // Check both persisted conversation exclusion and the selected runtime/branch's own cwd.
        // Reader::exclusion prefers indexed cwd, so its fallback check alone is insufficient here.
        for session in [Some(scope.session_id.as_str()), None] {
            if reader.exclusion(&scope.agent, session, Some(&cwd))?.is_some() {
                return Err(ChatFileIssue::ExcludedConversation.into());
            }
        }
        if cwd != scope.cwd {
            return Err(ChatFileIssue::ScopeChanged.into());
        }
        let row = entries
            .iter()
            .find(|entry| entry.id == entry_id)
            .filter(|entry| {
                matches!(
                    entry.kind,
                    ChatKind::User | ChatKind::Assistant | ChatKind::Context | ChatKind::Task
                )
            })
            .ok_or(ChatFileIssue::ReferenceChanged)?;
        if !markdown::in_markdown(&row.text, target, kind) {
            return Err(ChatFileIssue::ReferenceChanged.into());
        }
        let reference = markdown::parse_markdown(target, kind)?;
        let root = std::fs::canonicalize(&cwd).map_err(|_| ChatFileIssue::MissingDirectory)?;
        if !root.is_dir() {
            return Err(ChatFileIssue::MissingDirectory.into());
        }
        // A root that contains home must not expose the user's whole home through body references.
        let home = self.host().home;
        if root.parent().is_none()
            || (!home.as_os_str().is_empty()
                && std::fs::canonicalize(home).ok().is_some_and(|home| under(&home, &root)))
        {
            return Err(ChatFileIssue::OutsideScope.into());
        }
        let lexical_root = Path::new(&cwd);
        if !lexical_root.is_absolute() {
            return Err(ChatFileIssue::MissingDirectory.into());
        }
        let authored = Path::new(&reference.path);
        if authored.is_absolute() {
            if let Some(preview) = temporary::read(adapters, reader, scope, &reference)? {
                return Ok(preview);
            }
            if !under(&normalize(authored)?, &normalize(lexical_root)?) {
                return Err(ChatFileIssue::OutsideScope.into());
            }
        }
        let selected = resolve(lexical_root, &reference.path, &entries)?;
        let canonical = contained(&root, &selected)?;
        let preview = preview::read(&canonical, reference)?;
        // A changed symlink or directory is not permission to return content under a new target.
        if contained(&root, &selected)? != canonical {
            return Err(ChatFileIssue::ScopeChanged.into());
        }
        Ok(preview)
    }

    fn reference_entries(
        &self,
        scope: &ChatFileScope,
        history: impl FnOnce() -> Result<ChatHistory, ChatError>,
    ) -> Result<(String, Vec<ChatEntry>), ChatError> {
        if let Some(id) = &scope.runtime_id {
            let view = self.snapshot(id).map_err(|_| ChatFileIssue::ScopeChanged)?;
            if view.agent != scope.agent || view.session_id.as_deref() != Some(&scope.session_id) {
                return Err(ChatFileIssue::ScopeChanged.into());
            }
            Ok((view.cwd, view.entries))
        } else {
            let history = history()?;
            if history.agent != scope.agent || history.session_id != scope.session_id {
                return Err(ChatFileIssue::ScopeChanged.into());
            }
            Ok((history.cwd.ok_or(ChatFileIssue::MissingDirectory)?, history.entries))
        }
    }
}

fn resolve(root: &Path, authored: &str, entries: &[ChatEntry]) -> Result<PathBuf, ChatError> {
    if foreign_path(authored) {
        return Err(ChatFileIssue::OutsideScope.into());
    }
    let path = Path::new(authored);
    let direct = if path.is_absolute() { path.to_owned() } else { join_relative(root, path)? };
    // Lexical proof must never become the path used for IO: `link/../file` has filesystem-owned
    // semantics, and a missing intermediate component cannot be removed to manufacture a hit.
    let root_proof = normalize(root)?;
    if !under(&normalize(&direct)?, &root_proof) {
        return Err(ChatFileIssue::OutsideScope.into());
    }
    if existence(direct.try_exists())? {
        return Ok(direct);
    }
    // Absolute targets do not become suffix searches when missing; neither do traversing paths.
    if path.is_absolute() || path.components().any(|part| part == Component::ParentDir) {
        return Err(ChatFileIssue::MissingFile.into());
    }
    let suffix = normalize(path)?;
    let observed = entries.iter().flat_map(|entry| &entry.paths).filter_map(|path| {
        if foreign_path(path) {
            return None;
        }
        let path = Path::new(path);
        let full = if path.is_absolute() { path.to_owned() } else { join_relative(root, path).ok()? };
        (under(&normalize(&full).ok()?, &root_proof) && full.ends_with(&suffix)).then_some(full)
    });
    if let Some(path) = discovery::observed_file(observed)? {
        return Ok(path);
    }
    discovery::find(root, &suffix)
}

fn existence(result: std::io::Result<bool>) -> Result<bool, ChatFileIssue> {
    match result {
        Err(error) if discovery::missing_path(&error) => Ok(false),
        result => result.map_err(|error| discovery::io(&error)),
    }
}

fn contained(root: &Path, selected: &Path) -> Result<PathBuf, ChatFileIssue> {
    let canonical = std::fs::canonicalize(selected).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            ChatFileIssue::MissingFile
        } else {
            discovery::io(&error)
        }
    })?;
    if !under(&canonical, root) {
        return Err(ChatFileIssue::OutsideScope);
    }
    Ok(canonical)
}

/// PathBuf::push removes dot components when its Windows base is verbatim. Append OS strings
/// instead, after refusing rooted or prefixed children (std::path::PathBuf::push documentation).
fn join_relative(root: &Path, relative: &Path) -> Result<PathBuf, ChatFileIssue> {
    if relative.components().any(|part| matches!(part, Component::RootDir | Component::Prefix(_))) {
        return Err(ChatFileIssue::OutsideScope);
    }
    if relative.as_os_str().is_empty() {
        return Ok(root.to_owned());
    }
    let mut joined = root.as_os_str().to_os_string();
    let last = joined.as_encoded_bytes().last().copied();
    if last != Some(b'/') && !(cfg!(windows) && last == Some(b'\\')) {
        joined.push(std::path::MAIN_SEPARATOR_STR);
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        if matches!(root.components().next(), Some(Component::Prefix(prefix)) if prefix.kind().is_verbatim())
        {
            // Extended-length Windows paths require backslash separators. Preserve native units
            // and dot components while adapting the relative path's ordinary Windows syntax.
            let units: Vec<_> = relative.as_os_str().encode_wide().map(windows_separator).collect();
            joined.push(std::ffi::OsString::from_wide(&units));
            return Ok(PathBuf::from(joined));
        }
    }
    joined.push(relative.as_os_str());
    Ok(PathBuf::from(joined))
}

#[cfg(any(windows, test))]
fn windows_separator(unit: u16) -> u16 {
    if unit == u16::from(b'/') { u16::from(b'\\') } else { unit }
}

fn under(path: &Path, root: &Path) -> bool {
    let mut parts = path.components();
    root.components().all(|base| parts.next().is_some_and(|part| equivalent_component(part, base)))
}

fn equivalent_component(left: Component<'_>, right: Component<'_>) -> bool {
    #[cfg(windows)]
    if let (Component::Prefix(left), Component::Prefix(right)) = (left, right) {
        use std::path::Prefix::{Disk, VerbatimDisk};
        // std normalizes drive letters, but ordinary and extended-length disk prefixes remain
        // different variants. Compare their volume identity without rewriting IO spelling or
        // folding directory names (Rust 1.97 std::path::Prefix / Case sensitivity documentation).
        if let (Disk(a) | VerbatimDisk(a), Disk(b) | VerbatimDisk(b)) = (left.kind(), right.kind()) {
            return a == b;
        }
    }
    left == right
}

fn normalize(path: &Path) -> Result<PathBuf, ChatFileIssue> {
    let mut clean = PathBuf::new();
    for part in path.components() {
        match part {
            Component::ParentDir if !clean.pop() => return Err(ChatFileIssue::OutsideScope),
            Component::ParentDir | Component::CurDir => {}
            part => clean.push(part.as_os_str()),
        }
    }
    if clean.as_os_str().is_empty() {
        return Err(ChatFileIssue::InvalidReference);
    }
    Ok(clean)
}

fn foreign_path(path: &str) -> bool {
    // A Windows drive/UNC target cannot silently become a relative path on Unix.
    !cfg!(windows) && (path.starts_with("\\\\") || path.as_bytes().get(1) == Some(&b':'))
}
