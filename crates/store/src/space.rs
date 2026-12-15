//! How much room the volume holding Catch's data has left, which a backup checks before it copies
//! the databases (ADR-0008).

use std::path::Path;

/// Bytes this user may still write on the volume that holds `dir`: blocks reserved for the
/// superuser and space beyond a quota do not count.
#[cfg(unix)]
pub fn available_space(dir: &Path) -> std::io::Result<u64> {
    let stat = rustix::fs::statvfs(dir)?;
    Ok(stat.f_bavail.saturating_mul(stat.f_frsize))
}

/// Bytes this user may still write on the volume that holds `dir`: space beyond a quota does not
/// count.
#[cfg(windows)]
#[allow(unsafe_code)]
pub fn available_space(dir: &Path) -> std::io::Result<u64> {
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let dir = windows::core::HSTRING::from(dir);
    let mut available = 0;
    // SAFETY: `dir` is a NUL-terminated wide string that outlives the call, the one out pointer
    // points at a live u64, and the totals left out are optional.
    unsafe { GetDiskFreeSpaceExW(&dir, Some(&raw mut available), None, None) }?;
    Ok(available)
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_volume_of_a_directory_reports_its_room() {
        let dir = tempfile::tempdir().unwrap();
        assert!(super::available_space(dir.path()).unwrap() > 0);
    }
}
