//! The entries of a Windows `Path` value, separated by `;`. Splitting it and joining the parts again
//! gives back the same text, so every entry but the one Catch adds or removes is kept exactly,
//! empty ones and the order included.

use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::path::Path;

pub(super) fn contains(path: &str, entry: &str) -> bool {
    path.split(';').any(|each| each == entry)
}

/// `path` with `entry` last, after the user's own entries. A `path` that ends in `;` ends in an
/// empty entry, which is kept, so removing `entry` gives back exactly what was there.
pub(super) fn with(path: &str, entry: &str) -> String {
    if path.is_empty() { entry.to_owned() } else { format!("{path};{entry}") }
}

/// `path` without the last entry that is exactly `entry`, which is where Catch adds its own; another
/// of the same text is the user's, and stays with every other entry as it is.
pub(super) fn without(path: &str, entry: &str) -> String {
    let mut entries = path.split(';').collect::<Vec<_>>();
    if let Some(last) = entries.iter().rposition(|each| *each == entry) {
        entries.remove(last);
    }
    entries.join(";")
}

/// What of the command a `Path` holds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Found {
    Absent,
    /// The entry Catch recorded, which names the folder the CLI is in.
    Catchs,
    /// The entry Catch recorded for a folder the app is no longer in.
    Moved(String),
    /// An entry the user made that names the folder.
    Theirs,
}

/// What `path` holds of the folder `dir`, given the entry Catch `recorded` and the `entry` it adds
/// for `dir` now; `vars` as in [`names`]. An entry of the user's for the folder makes the command
/// theirs even beside Catch's entry for a folder the app left, which stays recorded for removal.
pub(super) fn found(
    path: &str,
    recorded: Option<&str>,
    entry: &str,
    dir: &Path,
    vars: Option<&BTreeMap<OsString, OsString>>,
) -> Found {
    let recorded = recorded.filter(|recorded| contains(path, recorded));
    if recorded == Some(entry) {
        return Found::Catchs;
    }
    if path.split(';').any(|each| Some(each) != recorded && names(each, dir, vars)) {
        return Found::Theirs;
    }
    recorded.map_or(Found::Absent, |recorded| Found::Moved(recorded.to_owned()))
}

/// Whether `entry` names `dir` as Windows finds commands there: ignoring case, quotes, a trailing
/// separator and which separator is written, and with its `%NAME%` references expanded from `vars`
/// (whose names are uppercase) when given. Windows expands them only in a `Path` stored as
/// expandable text; in plain text they stay as written.
pub(super) fn names(entry: &str, dir: &Path, vars: Option<&BTreeMap<OsString, OsString>>) -> bool {
    let entry = vars.map_or_else(|| entry.to_owned(), |vars| expanded(entry, vars));
    normalized(&entry) == normalized(&dir.display().to_string())
}

fn expanded(entry: &str, vars: &BTreeMap<OsString, OsString>) -> String {
    let mut out = String::new();
    let mut rest = entry;
    while let Some(start) = rest.find('%') {
        let Some(length) = rest[start + 1..].find('%') else { break };
        let name = &rest[start + 1..start + 1 + length];
        out.push_str(&rest[..start]);
        match vars.get(OsStr::new(&name.to_uppercase())).and_then(|value| value.to_str()) {
            Some(value) => out.push_str(value),
            // Windows leaves a reference to a variable that is not set as it is written.
            None => out.push_str(&rest[start..start + length + 2]),
        }
        rest = &rest[start + length + 2..];
    }
    out.push_str(rest);
    out
}

fn normalized(entry: &str) -> String {
    let entry = entry.trim().trim_matches('"').replace('/', "\\");
    entry.trim_end_matches('\\').to_lowercase()
}

/// The text of `dir` as an entry in `Path`: without the `\\?\` prefix of a verbatim path, which
/// the command prompt does not search.
pub(super) fn entry_for(dir: &Path) -> String {
    let text = dir.display().to_string();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with(r"UNC\") => rest.to_owned(),
        _ => text,
    }
}
