//! The text of an `apply_patch` call: `*** Begin Patch`, then per file an `*** Add File: <path>`,
//! `*** Update File: <path>` (optionally `*** Move to: <path>`) or `*** Delete File: <path>`
//! header followed by its lines, then `*** End Patch`. The headers say which files a patch touches;
//! the lines between them are file contents.

const HEADER: &str = "*** ";

/// Only the header lines, which the archive keeps (ADR-0001 §4).
pub fn headers(patch: &str) -> String {
    patch.lines().filter(|line| line.starts_with(HEADER)).collect::<Vec<_>>().join("\n")
}

/// The first file the patch names.
pub fn first_path(patch: &str) -> Option<String> {
    patch.lines().find_map(|line| {
        ["*** Add File: ", "*** Update File: ", "*** Delete File: "]
            .iter()
            .find_map(|prefix| line.strip_prefix(prefix))
            .map(|path| path.trim().to_owned())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn headers_keep_paths_and_drop_contents() {
        let patch = "*** Begin Patch\n*** Add File: /w/a.md\n+secret line\n*** Update File: /w/b.rs\n@@\n-old\n+new\n*** Move to: /w/c.rs\n*** End Patch\n";
        assert_eq!(
            headers(patch),
            "*** Begin Patch\n*** Add File: /w/a.md\n*** Update File: /w/b.rs\n*** Move to: /w/c.rs\n*** End Patch"
        );
        assert_eq!(first_path(patch).as_deref(), Some("/w/a.md"));
    }
}
