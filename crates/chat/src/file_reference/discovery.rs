//! Bounded current-directory discovery. A partial search cannot establish a unique suffix.
use crate::ChatError;
use catch_domain::ChatFileIssue;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::mpsc;
use std::time::{Duration, Instant};

const MAX_BYTES: usize = 512 * 1024;
const MAX_ENTRIES: usize = 8192;
const MAX_DEPTH: usize = 32;

pub(super) fn find(cwd: &Path, suffix: &Path) -> Result<PathBuf, ChatError> {
    let deadline = Instant::now() + Duration::from_secs(5);
    let paths = match git_paths(cwd, deadline)? {
        Some(paths) => paths,
        None => filesystem_paths(cwd)?,
    };
    let deadline = deadline.min(Instant::now() + Duration::from_secs(1));
    let mut current = Vec::new();
    for (index, path) in paths.into_iter().filter(|path| path.ends_with(suffix)).enumerate() {
        candidate_budget(index, deadline)?;
        if current_file(cwd, &path, deadline)? {
            current.push(path);
        }
    }
    Ok(super::join_relative(cwd, &unique(current.into_iter())?.ok_or(ChatFileIssue::NotFoundInSearch)?)?)
}

/// Observations establish candidate identity, not continued existence. Check their exact authored
/// paths without walking directories or normalizing symlink/parent components used for final IO.
pub(super) fn observed_file(paths: impl Iterator<Item = PathBuf>) -> Result<Option<PathBuf>, ChatFileIssue> {
    let deadline = Instant::now() + Duration::from_secs(1);
    let mut current = Vec::new();
    for (index, path) in paths.enumerate() {
        candidate_budget(index, deadline)?;
        if regular_file(&path, deadline)? {
            current.push(path);
        }
    }
    unique(current.into_iter())
}

fn candidate_budget(index: usize, deadline: Instant) -> Result<(), ChatFileIssue> {
    if index >= MAX_ENTRIES || Instant::now() >= deadline {
        return Err(ChatFileIssue::SearchLimit);
    }
    Ok(())
}

pub(super) fn missing_path(error: &std::io::Error) -> bool {
    // A parent replaced by a regular file makes the remaining target absent too (the same
    // negative lookup classification as catch-engine's source health); other IO remains unknown.
    matches!(error.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory)
}

fn regular_file(path: &Path, deadline: Instant) -> Result<bool, ChatFileIssue> {
    let metadata = match std::fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if missing_path(&error) => return Ok(false),
        Err(error) => return Err(io(&error)),
    };
    candidate_budget(0, deadline)?;
    Ok(metadata.is_file())
}

/// Git's index can name deleted paths. Only existing regular files participate in uniqueness;
/// errors other than disappearance cannot be ignored as though the search were complete.
fn current_file(cwd: &Path, relative: &Path, deadline: Instant) -> Result<bool, ChatFileIssue> {
    let mut selected = cwd.to_owned();
    let mut parts = relative.components().peekable();
    let mut depth = 0;
    while let Some(part) = parts.next() {
        depth += 1;
        if depth > MAX_DEPTH || Instant::now() >= deadline {
            return Err(ChatFileIssue::SearchLimit);
        }
        let Component::Normal(name) = part else { return Err(ChatFileIssue::OutsideScope) };
        selected = super::join_relative(&selected, Path::new(name))?;
        let metadata = match std::fs::symlink_metadata(&selected) {
            Ok(metadata) => metadata,
            Err(error) if missing_path(&error) => return Ok(false),
            Err(error) => return Err(io(&error)),
        };
        if parts.peek().is_some() {
            if !metadata.is_dir() || metadata.file_type().is_symlink() {
                return Ok(false);
            }
        } else {
            if metadata.file_type().is_symlink() {
                return regular_file(&selected, deadline);
            }
            candidate_budget(0, deadline)?;
            return Ok(metadata.is_file());
        }
    }
    Ok(false)
}

pub(super) fn unique(paths: impl Iterator<Item = PathBuf>) -> Result<Option<PathBuf>, ChatFileIssue> {
    let mut paths: Vec<_> = paths.collect();
    paths.sort_unstable();
    paths.dedup();
    match paths.len() {
        0 => Ok(None),
        1 => Ok(paths.pop()),
        _ => Err(ChatFileIssue::Ambiguous),
    }
}

fn git_paths(cwd: &Path, deadline: Instant) -> Result<Option<Vec<PathBuf>>, ChatError> {
    // ADR-0006's fixed builtin has no pathspec supplied by the webview. NUL preserves spaces and
    // newlines in filenames; non-UTF-8 output cannot establish complete, unambiguous results.
    let mut command = crate::files::git_without_user_config();
    command
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .args([
            "--no-pager",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.hooksPath=",
            "-c",
            "core.excludesFile=",
        ])
        .arg("-C")
        .arg(cwd)
        .args(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "."])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(io(&error).into()),
    };
    let stdout = child.stdout.take().expect("piped stdout");
    let (send, receive) = mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = stdout.take((MAX_BYTES + 1) as u64).read_to_end(&mut bytes);
        let _ = send.send((result, bytes));
    });
    let received = receive.recv_timeout(deadline.saturating_duration_since(Instant::now()));
    while !matches!(child.try_wait(), Ok(Some(_))) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    if !matches!(child.try_wait(), Ok(Some(_))) {
        let _ = child.kill();
    }
    let status =
        child.wait().map_err(|_| ChatError::Shutdown(catch_domain::shutdown::ShutdownError::Unconfirmed))?;
    let (read, bytes) = received.map_err(|_| ChatFileIssue::SearchLimit)?;
    read.map_err(|error| io(&error))?;
    if bytes.len() > MAX_BYTES || Instant::now() >= deadline {
        return Err(ChatFileIssue::SearchLimit.into());
    }
    if !status.success() {
        return Ok(None);
    }
    let paths = String::from_utf8(bytes).map_err(|_| ChatFileIssue::SearchLimit)?;
    Ok(Some(paths.split_terminator('\0').map(PathBuf::from).collect()))
}

fn filesystem_paths(cwd: &Path) -> Result<Vec<PathBuf>, ChatFileIssue> {
    let deadline = Instant::now() + Duration::from_secs(1);
    let mut pending = vec![(PathBuf::new(), 0)];
    let mut files = Vec::new();
    let mut seen = 0;
    while let Some((relative, depth)) = pending.pop() {
        for entry in std::fs::read_dir(super::join_relative(cwd, &relative)?).map_err(|error| io(&error))? {
            seen += 1;
            if seen > MAX_ENTRIES || Instant::now() >= deadline {
                return Err(ChatFileIssue::SearchLimit);
            }
            let entry = entry.map_err(|error| io(&error))?;
            let name = entry.file_name();
            if name == ".git" {
                continue;
            }
            let path = relative.join(name);
            let kind = entry.file_type().map_err(|error| io(&error))?;
            if kind.is_dir() {
                if depth >= MAX_DEPTH {
                    return Err(ChatFileIssue::SearchLimit);
                }
                pending.push((path, depth + 1));
            } else if kind.is_file() || kind.is_symlink() {
                // Directory symlinks are never followed. Canonical containment is checked for a
                // selected file before opening it, even when Git listed the path.
                files.push(path);
            }
        }
    }
    Ok(files)
}

pub(super) fn io(error: &std::io::Error) -> ChatFileIssue {
    ChatFileIssue::ReadFailed { detail: catch_domain::SystemText::of(error) }
}
