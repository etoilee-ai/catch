//! Whether a working directory lies in an excluded directory (PRD NFR-09), which written files a
//! path names, and where a file lies in its working tree. Agents record the paths the operating system gave them and people pick or
//! type the paths they mean, so one file or directory can be spelled in several ways. Paths are
//! compared as the platform's file systems compare them, and when in doubt they match: exclusion
//! keeps content private.

use unicode_normalization::UnicodeNormalization;

/// How the default file systems of the platform Catch runs on tell paths apart.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Platform {
    /// NTFS: `\` and `/` both separate and case is ignored. Names in different Unicode
    /// normalization forms are different files, so they stay as they are.
    Windows,
    /// APFS: only `/` separates (`\` is an ordinary character in a name), and neither case nor
    /// Unicode normalization tells names apart: `Café` composed and decomposed are one file.
    Mac,
    /// Only `/` separates, and case and normalization count.
    Other,
}

const PLATFORM: Platform = if cfg!(windows) {
    Platform::Windows
} else if cfg!(target_os = "macos") {
    Platform::Mac
} else {
    Platform::Other
};

/// Whether `path` is the directory `dir` or lies below it, as the platform's file systems compare
/// paths: on macOS `~/desktop/app` lies in `~/Desktop`.
pub fn is_under(path: &str, dir: &str) -> bool {
    under(path, dir, PLATFORM)
}

/// A path as the platform's file systems compare paths: the spellings of one file have one key,
/// and on macOS `/w/App.rs` and `/w/app.rs` do.
pub(crate) fn file_key(path: &str) -> String {
    key(path, PLATFORM)
}

/// The names that lead from the directory `dir` down to `path`, as `path` spells them, when `path`
/// is `dir` or lies below it.
pub(crate) fn names_below<'a>(path: &'a str, dir: &str) -> Option<Vec<&'a str>> {
    names_below_on(path, dir, PLATFORM)
}

fn names_below_on<'a>(path: &'a str, dir: &str, platform: Platform) -> Option<Vec<&'a str>> {
    if !under(path, dir, platform) {
        return None;
    }
    // Keys keep each name and drop empty ones, so `dir` takes as many names as its key has.
    let depth = names(dir, platform).count();
    Some(names(path, platform).skip(depth).collect())
}

fn names(path: &str, platform: Platform) -> impl Iterator<Item = &str> {
    let path = if platform == Platform::Windows { without_verbatim_prefix(path) } else { path };
    path.split(separators(platform)).filter(|name| !name.is_empty())
}

/// An excluded directory as it is stored: without trailing separators, so `/w/a/` and `/w/a` are
/// one exclusion, while a root keeps its own (`/`).
pub fn dir_key(dir: &str) -> String {
    trimmed(dir, PLATFORM).to_owned()
}

fn trimmed(dir: &str, platform: Platform) -> &str {
    match dir.trim_end_matches(separators(platform)) {
        // Separators are single bytes.
        "" => dir.get(..1).unwrap_or(dir),
        trimmed => trimmed,
    }
}

fn separators(platform: Platform) -> &'static [char] {
    if platform == Platform::Windows { &['/', '\\'] } else { &['/'] }
}

fn under(path: &str, dir: &str, platform: Platform) -> bool {
    let (path, dir) = (key(path, platform), key(dir, platform));
    // Only the root `/` keeps a separator at its end.
    path.strip_prefix(&dir).is_some_and(|rest| rest.is_empty() || dir.ends_with('/') || rest.starts_with('/'))
}

/// The path's components joined by `/`, after a `/` when the path starts at a root. Repeated or
/// trailing separators name the same directory.
fn key(path: &str, platform: Platform) -> String {
    let unprefixed = if platform == Platform::Windows { without_verbatim_prefix(path) } else { path };
    let root = if unprefixed.starts_with(separators(platform)) { "/" } else { "" };
    let key = format!("{root}{}", names(path, platform).collect::<Vec<_>>().join("/"));
    match platform {
        Platform::Windows => key.to_lowercase(),
        Platform::Mac => key.to_lowercase().nfc().collect(),
        Platform::Other => key,
    }
}

/// `\\?\C:\x` names `C:\x` and `\\?\UNC\server\share` names `\\server\share`: the prefix
/// only tells Windows not to parse the rest. What remains of a UNC path starts at a root, as
/// `\\server\share` does.
fn without_verbatim_prefix(path: &str) -> &str {
    let Some(rest) = path.strip_prefix(r"\\?\") else {
        return path;
    };
    match rest.get(..4) {
        Some(unc) if unc.eq_ignore_ascii_case(r"UNC\") => &rest[3..],
        _ => rest,
    }
}

#[cfg(test)]
mod tests {
    use super::Platform::{Mac, Other, Windows};
    use super::{key, names_below_on, trimmed, under};

    #[test]
    fn a_stored_directory_loses_trailing_separators_but_a_root_keeps_its_own() {
        for platform in [Windows, Mac, Other] {
            assert_eq!(trimmed("/w/a//", platform), "/w/a");
            assert_eq!(trimmed("/w/a", platform), "/w/a");
            assert_eq!(trimmed("/", platform), "/");
            assert_eq!(trimmed("//", platform), "/");
        }
        assert_eq!(trimmed("/Users/me/notes\\", Mac), "/Users/me/notes\\");
        assert_eq!(trimmed("/home/me/notes\\", Other), "/home/me/notes\\");
        assert_eq!(trimmed("C:\\me\\notes\\", Windows), "C:\\me\\notes");
        assert_eq!(trimmed("\\", Windows), "\\");
        // A drive's root loses its separator yet still takes everything on the drive.
        assert_eq!(trimmed("C:\\", Windows), "C:");
        assert!(under("C:\\work\\app", "C:", Windows));
    }

    #[test]
    fn spellings_of_one_directory_match_and_neighbours_do_not() {
        for platform in [Windows, Mac, Other] {
            assert!(under("/w/secret", "/w/secret/", platform));
            assert!(under("/w/secret/app", "/w/secret", platform));
            assert!(under("/w//secret/app", "/w/secret", platform));
            assert!(!under("/w/secret-other", "/w/secret", platform));
            assert!(!under("/w", "/w/secret", platform));
            assert!(under("/w/app", "/", platform));
        }
        assert!(under("C:/Work/Secret/app", "C:\\Work\\Secret", Windows));
        assert!(under("c:\\work\\secret\\app", "C:\\Work\\Secret", Windows));
        assert!(under("C:\\work\\app", "C:\\", Windows));
        assert!(!under("C:\\work\\app", "/", Windows));
        assert!(under("\\\\server\\share\\app", "//server/share", Windows));
        assert!(under("/Users/me/Secret/app", "/users/me/secret", Mac));
        assert!(!under("/home/me/Secret/app", "/home/me/secret", Other));
    }

    #[test]
    fn a_backslash_separates_only_on_windows() {
        for platform in [Mac, Other] {
            assert!(!under("/Users/me/private\\notes", "/Users/me/private/notes", platform));
            assert!(under("/Users/me/private\\notes/app", "/Users/me/private\\notes", platform));
        }
        assert!(under("C:\\me\\private\\notes", "C:/me/private/notes", Windows));
    }

    #[test]
    fn a_windows_verbatim_prefix_names_the_same_directory() {
        assert!(under("c:\\work\\secret\\app", r"\\?\C:\Work\Secret", Windows));
        assert!(under(r"\\?\C:\Work\Secret\app", "C:\\work\\secret", Windows));
        assert!(under(r"\\server\share\app", r"\\?\UNC\server\share", Windows));
        assert!(under(r"\\?\unc\server\share\app", r"\\server\share", Windows));
        assert!(!under(r"\\?\C:\Work\Secret-other", "C:\\Work\\Secret", Windows));
    }

    #[test]
    fn composed_and_decomposed_names_are_one_directory_on_macos_only() {
        let (composed, decomposed) = ("/Users/me/Caf\u{e9}", "/Users/me/Cafe\u{301}");
        assert!(under(&format!("{decomposed}/app"), composed, Mac));
        assert!(under(&format!("{composed}/app"), decomposed, Mac));
        assert!(under("/Users/me/CAF\u{c9}/app", decomposed, Mac));
        for platform in [Windows, Other] {
            assert!(!under(&format!("{decomposed}/app"), composed, platform));
        }
    }

    #[test]
    fn a_file_matches_its_spellings_on_each_platform() {
        for platform in [Windows, Mac, Other] {
            assert_eq!(key("/w//app/retry.rs", platform), key("/w/app/retry.rs", platform));
            assert_ne!(key("/w/app/retry.rs", platform), key("/w/app/retry.rs.bak", platform));
        }
        assert_eq!(key("/w/App/Retry.rs", Mac), key("/w/app/retry.rs", Mac));
        assert_ne!(key("/w/App/Retry.rs", Other), key("/w/app/retry.rs", Other));
        assert_eq!(key(r"\\?\C:\Work\retry.rs", Windows), key("c:/work/retry.rs", Windows));
    }

    #[test]
    fn a_path_is_found_below_its_working_tree_by_the_names_it_spells() {
        for platform in [Windows, Mac, Other] {
            assert_eq!(
                names_below_on("/w/app//src/retry.rs", "/w/app/", platform),
                Some(vec!["src", "retry.rs"])
            );
            assert_eq!(names_below_on("/w/app", "/w/app", platform), Some(vec![]));
            assert_eq!(names_below_on("/w/app-fix/src/retry.rs", "/w/app", platform), None);
            assert_eq!(names_below_on("/w/app/retry.rs", "/", platform), Some(vec!["w", "app", "retry.rs"]));
        }
        assert_eq!(names_below_on("/W/App/Src/retry.rs", "/w/app", Mac), Some(vec!["Src", "retry.rs"]));
        assert_eq!(names_below_on("/W/App/Src/retry.rs", "/w/app", Other), None);
        assert_eq!(
            names_below_on(r"\\?\C:\Work\src\retry.rs", "c:/work", Windows),
            Some(vec!["src", "retry.rs"])
        );
    }
}
