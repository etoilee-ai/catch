use std::fs;
use std::os::unix::fs::symlink;

use crate::open::{Action, OpenError, Os, launch};
use crate::terminal_command::shown;

#[test]
fn a_link_whose_target_is_gone_is_shown_in_its_folder() {
    let dir = tempfile::tempdir().unwrap();
    let link = dir.path().join("catch");
    symlink(dir.path().join("Old.app/Contents/MacOS/catch"), &link).unwrap();

    // Finder selects only what resolves, so the folder the link is in opens instead.
    assert_eq!(shown(&link, Os::Mac).unwrap(), launch(dir.path(), Action::Open, Os::Mac));
}

#[test]
fn what_resolves_is_selected_and_nothing_there_is_missing() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("catch");
    fs::write(&file, "").unwrap();
    let link = dir.path().join("catch-link");
    symlink(&file, &link).unwrap();

    assert_eq!(shown(&file, Os::Mac).unwrap(), launch(&file, Action::Reveal, Os::Mac));
    assert_eq!(shown(&link, Os::Mac).unwrap(), launch(&link, Action::Reveal, Os::Mac));
    assert!(matches!(shown(&dir.path().join("gone"), Os::Mac), Err(OpenError::Missing(_))));
}
