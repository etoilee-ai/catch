//! A separate, image-only capability. No project discovery or external reveal uses this scope.
use super::{discovery, under};
use crate::ChatError;
use cap_fs_ext::{DirExt as _, FollowSymlinks, OpenOptionsFollowExt as _, OpenOptionsSyncExt as _};
use cap_std::fs::{Dir, OpenOptions};
use catch_domain::{ChatFileIssue, ChatFileLocation, ChatFilePreview, ChatFileReference, ChatFileScope};
use catch_query::preview::read_prefix;
use catch_source::{SourceAdapter, raster};
use catch_store::Reader;
use std::path::{Component, Path, PathBuf};

pub(super) fn read(
    adapters: &[SourceAdapter],
    reader: &Reader,
    scope: &ChatFileScope,
    requested: &ChatFileReference,
) -> Result<Option<ChatFilePreview>, ChatError> {
    let Some(allowed) = adapters
        .iter()
        .find(|adapter| adapter.id.as_str() == scope.agent)
        .and_then(|adapter| adapter.reader.temporary_image_scope(Path::new(&scope.cwd), &scope.session_id))
    else {
        return Ok(None);
    };
    let target = Path::new(&requested.path);
    if !target.extension().and_then(|extension| extension.to_str()).is_some_and(|extension| {
        ["png", "jpg", "jpeg", "webp", "gif"].iter().any(|allowed| extension.eq_ignore_ascii_case(allowed))
    }) {
        return Ok(None);
    }
    let lexical = suffix(target, &allowed.base.join(&allowed.relative));
    let base = match std::fs::canonicalize(&allowed.base) {
        Ok(base) => base,
        Err(error) if lexical.is_some() => return Err(file_error(&error).into()),
        Err(_) => return Ok(None),
    };
    let root = base.join(&allowed.relative);
    let Some(relative) = lexical.or_else(|| suffix(target, &root)) else {
        return Ok(None);
    };
    if scope.branch_id.is_some() || requested.line.is_some() || requested.column.is_some() {
        return Err(ChatFileIssue::OutsideScope.into());
    }
    let parts = components(&allowed.relative)?.into_iter().chain(components(&relative)?).collect::<Vec<_>>();
    let resolved = root.join(&relative);
    // The selected session/cwd exclusions have already passed; an independently excluded temp
    // directory must not be readable just because its project is allowed.
    let configured = allowed.base.join(&allowed.relative).join(&relative);
    for path in [target, resolved.as_path(), configured.as_path()] {
        if reader
            .exclusion(&scope.agent, None, Some(path.to_str().ok_or(ChatFileIssue::InvalidReference)?))?
            .is_some()
        {
            return Err(ChatFileIssue::ExcludedConversation.into());
        }
    }
    let file = open(&base, &parts)?;
    let image = read_prefix(file, raster::IMAGE_LIMIT).map_err(|error| file_error(&error))?;
    if image.truncated {
        return Err(ChatFileIssue::ImageTooLarge.into());
    }
    let data_url = raster::data_url(&image.bytes).map_err(|issue| match issue {
        raster::RasterIssue::TooLarge => ChatFileIssue::ImageTooLarge,
        raster::RasterIssue::Unsupported => ChatFileIssue::UnsupportedImage,
        raster::RasterIssue::Malformed => ChatFileIssue::MalformedImage,
    })?;
    Ok(Some(ChatFilePreview {
        path: resolved.to_str().ok_or(ChatFileIssue::InvalidReference)?.into(),
        image_data_url: Some(data_url),
        text: String::new(),
        first_line: 0,
        last_line: 0,
        truncated: false,
        requested: requested.clone(),
        location: ChatFileLocation::Visible,
    }))
}

fn suffix(path: &Path, root: &Path) -> Option<PathBuf> {
    under(path, root).then(|| path.components().skip(root.components().count()).collect())
}

fn components(path: &Path) -> Result<Vec<&std::ffi::OsStr>, ChatFileIssue> {
    path.components()
        .map(|part| match part {
            Component::Normal(name) => Ok(name),
            _ => Err(ChatFileIssue::OutsideScope),
        })
        .collect()
}

fn open(base: &Path, parts: &[&std::ffi::OsStr]) -> Result<cap_std::fs::File, ChatFileIssue> {
    let (name, parents) = parts.split_last().ok_or(ChatFileIssue::OutsideScope)?;
    let mut directory =
        Dir::open_ambient_dir(base, cap_std::ambient_authority()).map_err(|error| file_error(&error))?;
    for parent in parents {
        if directory.symlink_metadata(parent).map_err(|error| file_error(&error))?.is_symlink() {
            return Err(ChatFileIssue::OutsideScope);
        }
        directory = directory.open_dir_nofollow(parent).map_err(|error| file_error(&error))?;
    }
    let metadata = directory.symlink_metadata(name).map_err(|error| file_error(&error))?;
    if metadata.is_symlink() {
        return Err(ChatFileIssue::OutsideScope);
    }
    if !metadata.is_file() {
        return Err(ChatFileIssue::NotFile);
    }
    let mut options = OpenOptions::new();
    // A regular file can be replaced by a FIFO between metadata and open. Never wait on it.
    options.read(true).follow(FollowSymlinks::No).nonblock(true);
    let file = directory.open_with(name, &options).map_err(|error| file_error(&error))?;
    if !file.metadata().map_err(|error| file_error(&error))?.is_file() {
        return Err(ChatFileIssue::NotFile);
    }
    Ok(file)
}

fn file_error(error: &std::io::Error) -> ChatFileIssue {
    if error.kind() == std::io::ErrorKind::NotFound {
        ChatFileIssue::MissingFile
    } else {
        discovery::io(error)
    }
}
