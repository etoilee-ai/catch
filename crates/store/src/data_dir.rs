use std::path::PathBuf;

use catch_domain::{BuildChannel, HostEnv};

/// Each build channel has its own local data directory (ADR-0001 §11). `CATCH_DATA_DIR` is an
/// explicit override for tests and users who deliberately choose a shared profile.
pub fn default_data_dir(host: &HostEnv) -> PathBuf {
    data_dir(host, BuildChannel::current())
}

pub(crate) fn data_dir(host: &HostEnv, channel: BuildChannel) -> PathBuf {
    if let Some(dir) = host.var_os("CATCH_DATA_DIR") {
        return PathBuf::from(dir);
    }
    if cfg!(target_os = "macos") {
        host.home.join("Library/Application Support").join(channel.product_name())
    } else if cfg!(windows) {
        // Not the product name: the per-user installer puts the program in
        // `%LOCALAPPDATA%\<product name>`, and the archive must not sit among files an installer
        // replaces. This is the app's local data folder by Windows and Tauri convention; the
        // uninstaller removes it only when the user ticks "Delete app data" (unticked by default).
        local_app_data(host).join(channel.identifier())
    } else {
        host.var_os("XDG_DATA_HOME")
            .map_or_else(|| host.home.join(".local/share"), PathBuf::from)
            .join(channel.linux_directory())
    }
}

fn local_app_data(host: &HostEnv) -> PathBuf {
    host.var_os("LOCALAPPDATA").map_or_else(|| host.home.join("AppData/Local"), PathBuf::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Writer;

    #[test]
    fn channels_keep_separate_databases_and_writer_locks_in_their_documented_places() {
        let home = tempfile::tempdir().unwrap();
        let host = HostEnv { home: home.path().to_owned(), vars: Default::default() };
        let stable = data_dir(&host, BuildChannel::Stable);
        let expected = if cfg!(target_os = "macos") {
            host.home.join("Library/Application Support/Catch")
        } else if cfg!(windows) {
            host.home.join("AppData/Local/ai.etoilee.catch")
        } else {
            host.home.join(".local/share/catch")
        };
        assert_eq!(stable, expected);
        let paths: Vec<_> =
            [BuildChannel::Stable, BuildChannel::Dev, BuildChannel::Nightly, BuildChannel::Internal]
                .into_iter()
                .map(|channel| data_dir(&host, channel))
                .collect();
        let writers: Vec<_> = paths.iter().map(|path| Writer::open(path).unwrap()).collect();
        for path in &paths {
            assert!(path.join("archive.db").is_file());
        }
        drop(writers);
    }

    /// The NSIS installer installs each channel per user into `%LOCALAPPDATA%\<product name>`.
    #[test]
    #[cfg(windows)]
    fn windows_data_never_shares_the_install_directory() {
        let host = HostEnv { home: PathBuf::from("home"), vars: Default::default() };
        for channel in
            [BuildChannel::Dev, BuildChannel::Nightly, BuildChannel::Internal, BuildChannel::Stable]
        {
            let install = local_app_data(&host).join(channel.product_name());
            let data = data_dir(&host, channel);
            assert!(!data.starts_with(&install) && !install.starts_with(&data), "{channel:?}");
        }
    }

    #[test]
    fn an_explicit_profile_overrides_every_channel() {
        let host = HostEnv {
            home: PathBuf::from("unused"),
            vars: [("CATCH_DATA_DIR".into(), "chosen-profile".into())].into(),
        };
        for channel in
            [BuildChannel::Dev, BuildChannel::Nightly, BuildChannel::Internal, BuildChannel::Stable]
        {
            assert_eq!(data_dir(&host, channel), PathBuf::from("chosen-profile"));
        }
    }

    #[cfg(unix)]
    #[test]
    fn an_explicit_native_profile_never_falls_back_to_the_default_profile() {
        use std::{ffi::OsString, os::unix::ffi::OsStringExt};
        let path = OsString::from_vec(b"/profile-\xff".to_vec());
        let host = HostEnv { home: "/unused".into(), vars: [("CATCH_DATA_DIR".into(), path.clone())].into() };
        assert_eq!(data_dir(&host, BuildChannel::Dev), PathBuf::from(path));
    }
}
