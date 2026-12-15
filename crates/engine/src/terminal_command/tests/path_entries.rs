use std::collections::BTreeMap;
use std::path::Path;

use crate::terminal_command::path_entries::{Found, contains, entry_for, found, names, with, without};

const OURS: &str = r"C:\Users\someone\AppData\Local\Catch Test\bin";

#[test]
fn adding_and_removing_catchs_entry_keeps_every_other_entry_exactly() {
    for path in [
        "",
        r"C:\Tools",
        r"C:\Tools;",
        r";C:\Tools;;%USERPROFILE%\bin",
        r#"C:\Tools;"C:\Program Files\Quoted;Dir";C:\Last"#,
    ] {
        let added = with(path, OURS);
        assert!(contains(&added, OURS), "{path:?}");
        assert!(added.starts_with(path), "the user's entries stay first: {path:?}");
        assert_eq!(without(&added, OURS), path, "{path:?}");
    }
    // Only an entry that is exactly Catch's is removed.
    let path = format!(r"C:\Tools;{OURS}\;{OURS}");
    assert_eq!(without(&path, OURS), format!(r"C:\Tools;{OURS}\"));
    assert!(!contains(r"C:\Tools;C:\Users\someone\AppData\Local\Catch Test\bin\", OURS));
}

#[test]
fn an_entry_names_the_folder_as_windows_finds_commands_there() {
    let vars = BTreeMap::from([("LOCALAPPDATA".into(), r"C:\Users\someone\AppData\Local".into())]);
    let dir = Path::new(OURS);
    for entry in [
        OURS,
        r"%LocalAppData%\Catch Test\bin",
        r"c:\users\SOMEONE\appdata\local\catch test\bin\",
        r#""C:\Users\someone\AppData\Local\Catch Test\bin""#,
        "C:/Users/someone/AppData/Local/Catch Test/bin/",
    ] {
        assert!(names(entry, dir, Some(&vars)), "{entry:?}");
    }
    for entry in [
        r"%UNSET%\Catch Test\bin",
        r"C:\Users\someone\AppData\Local\Catch Test",
        r"C:\Users\someone\AppData\Local\Catch Test\bin\catch-test.exe",
        r"%LOCALAPPDATA%\Catch Test\bin2",
    ] {
        assert!(!names(entry, dir, Some(&vars)), "{entry:?}");
    }
    // Windows expands references only in a `Path` stored as expandable text; in plain text they
    // stay as written and name no folder.
    assert!(!names(r"%LOCALAPPDATA%\Catch Test\bin", dir, None));
    assert!(names(OURS, dir, None));
}

#[test]
fn catchs_entry_is_the_folder_without_the_verbatim_prefix() {
    assert_eq!(entry_for(Path::new(r"\\?\C:\Users\someone\AppData\Local\Catch Test\bin")), OURS);
    assert_eq!(entry_for(Path::new(OURS)), OURS);
    // A share keeps its prefix: without it the path would name something else.
    assert_eq!(entry_for(Path::new(r"\\?\UNC\server\share\bin")), r"\\?\UNC\server\share\bin");
}

#[test]
fn the_users_entry_for_the_folder_is_theirs_beside_catchs_for_a_folder_the_app_left() {
    let dir = Path::new(OURS);
    let old = r"C:\Old Place\bin";
    let path = format!(r"C:\Tools;{old};{OURS}");
    assert_eq!(found(&path, Some(old), OURS, dir, None), Found::Theirs);
    // Beside the user's entry for the folder spelled another way, Catch's own is still Catch's.
    assert_eq!(found(&format!(r"C:\Tools;{OURS}\;{OURS}"), Some(OURS), OURS, dir, None), Found::Catchs);
    assert_eq!(found(&format!(r"C:\Tools;{old}"), Some(old), OURS, dir, None), Found::Moved(old.to_owned()));
    assert_eq!(found(r"C:\Tools", Some(old), OURS, dir, None), Found::Absent);
}

#[test]
fn removing_catchs_entry_leaves_the_users_copy_of_the_same_text() {
    // Catch adds its entry last; another of the same text is the user's.
    assert_eq!(without(&format!(r"{OURS};C:\Tools;{OURS}"), OURS), format!(r"{OURS};C:\Tools"));
}
