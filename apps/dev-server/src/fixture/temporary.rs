//! Raster images an agent left in a conversation's temporary directory, such as the scratchpad
//! Claude Code gives each session, which a conversation may reference by its full path. The
//! directory is the adapter's own, under `CLAUDE_CODE_TMPDIR` the server points into its directory,
//! and depends on this machine's user; `{scratchpad:<session>}` in a `replace` value stands for it.

use std::path::{Path, PathBuf};

use catch_domain::HostEnv;
use serde::Deserialize;

/// `from`, relative to the fixture file, placed as `name` in the temporary directory the `agent`
/// gives `session` working in `cwd`, a directory under the home.
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TemporaryImage {
    pub agent: String,
    pub cwd: PathBuf,
    pub session: String,
    pub from: PathBuf,
    pub name: PathBuf,
}

/// Each session's temporary directory on `host`, as its agent's adapter names it, before the home
/// is made in `root`.
pub fn directories(
    images: &[TemporaryImage],
    host: &HostEnv,
    root: &Path,
) -> std::io::Result<Vec<(String, PathBuf)>> {
    // Claude Code names the directory by the home's owner; the home is not there yet, its
    // directory is, and the same user's.
    let adapters = catch_registry::adapters(&HostEnv { home: root.to_path_buf(), vars: host.vars.clone() });
    let home = &host.home;
    images
        .iter()
        .map(|image| {
            let scope = adapters
                .iter()
                .find(|adapter| adapter.id.as_str() == image.agent)
                .and_then(|adapter| {
                    adapter.reader.temporary_image_scope(&home.join(&image.cwd), &image.session)
                })
                .ok_or_else(|| {
                    std::io::Error::new(
                        std::io::ErrorKind::InvalidInput,
                        format!("{} gives session {} no temporary directory", image.agent, image.session),
                    )
                })?;
            Ok((image.session.clone(), scope.base.join(scope.relative)))
        })
        .collect()
}

/// Copies each image into its session's directory.
pub fn write(images: &[TemporaryImage], directories: &[(String, PathBuf)]) -> std::io::Result<()> {
    for (image, (_, directory)) in images.iter().zip(directories) {
        std::fs::create_dir_all(directory)?;
        std::fs::copy(&image.from, directory.join(&image.name))?;
    }
    Ok(())
}
