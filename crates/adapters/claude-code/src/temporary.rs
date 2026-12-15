//! Claude Code's per-user/project/session scratchpad layout (CLI 2.1.325).
use catch_domain::HostEnv;
use catch_source::TemporaryImageScope;
use std::path::{Path, PathBuf};

pub(super) fn scope(host: &HostEnv, cwd: &Path, session: &str) -> Option<TemporaryImageScope> {
    if !cwd.is_absolute()
        || session.is_empty()
        || !session.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
    {
        return None;
    }
    // The CLI replaces each non-ASCII-alphanumeric UTF-16 unit. Its long-path hash layout is
    // deliberately unsupported until that format has a verified compatibility contract.
    let encoded: String = cwd
        .to_str()?
        .encode_utf16()
        .map(|c| if c <= 127 && (c as u8).is_ascii_alphanumeric() { char::from(c as u8) } else { '-' })
        .collect();
    if encoded.len() > 200 {
        return None;
    }
    let base = host.var("CLAUDE_CODE_TMPDIR").map(PathBuf::from).or_else(|| default_base(cwd))?;
    if !base.is_absolute() {
        return None;
    }
    let user = user_id(host)?;
    Some(TemporaryImageScope {
        base,
        relative: PathBuf::from(format!("claude-{user}")).join(encoded).join(session).join("scratchpad"),
    })
}

#[cfg(unix)]
fn user_id(host: &HostEnv) -> Option<u32> {
    use std::os::unix::fs::MetadataExt as _;
    std::fs::metadata(&host.home).ok().map(|metadata| metadata.uid())
}

#[cfg(not(unix))]
fn user_id(_host: &HostEnv) -> Option<u32> {
    // Node's optional getuid is absent on Windows; the CLI uses zero there.
    Some(0)
}

#[cfg(not(windows))]
fn default_base(_cwd: &Path) -> Option<PathBuf> {
    Some(PathBuf::from("/tmp"))
}

#[cfg(windows)]
fn default_base(cwd: &Path) -> Option<PathBuf> {
    use std::path::{Component, Prefix};
    match cwd.components().next()? {
        Component::Prefix(prefix) => match prefix.kind() {
            Prefix::Disk(drive) | Prefix::VerbatimDisk(drive) => {
                Some(PathBuf::from(format!("{}:\\tmp", char::from(drive))))
            }
            _ => None,
        },
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scratchpads_bind_to_exact_cwd_and_session_with_utf16_encoding() {
        let dir = tempfile::tempdir().unwrap();
        let host = HostEnv {
            home: dir.path().into(),
            vars: [("CLAUDE_CODE_TMPDIR".into(), dir.path().join("temp").to_str().unwrap().into())].into(),
        };
        let cwd = dir.path().join("My app_😀");
        let scope = scope(&host, &cwd, "123-session").unwrap();
        assert_eq!(scope.base, dir.path().join("temp"));
        assert!(scope.relative.to_str().unwrap().contains("My-app---"));
        assert!(scope.relative.ends_with(Path::new("123-session").join("scratchpad")));
        assert_ne!(scope.relative, super::scope(&host, &cwd, "other").unwrap().relative);
        assert_ne!(scope.relative, super::scope(&host, &cwd.join("nested"), "123-session").unwrap().relative);
    }

    #[cfg(windows)]
    #[test]
    fn windows_default_uses_the_recorded_working_drive_and_zero_uid() {
        let host = HostEnv::default();
        let allowed = scope(&host, Path::new(r"D:\project"), "session").unwrap();
        assert_eq!(allowed.base, PathBuf::from(r"D:\tmp"));
        assert_eq!(allowed.relative, PathBuf::from(r"claude-0\D--project\session\scratchpad"));
        assert!(scope(&host, Path::new(r"\\server\share\project"), "session").is_none());
    }

    #[test]
    fn unreviewed_long_layouts_relative_bases_and_non_component_sessions_fail_closed() {
        let dir = tempfile::tempdir().unwrap();
        let host = HostEnv { home: dir.path().into(), ..Default::default() };
        for session in ["", "..", "../other", "parent/child", "parent\\child"] {
            assert!(scope(&host, dir.path(), session).is_none());
        }
        assert!(scope(&host, &dir.path().join("x".repeat(201)), "session").is_none());
        let mut relative = host;
        relative.vars.insert("CLAUDE_CODE_TMPDIR".into(), "relative".into());
        assert!(scope(&relative, dir.path(), "session").is_none());
    }
}
