//! A file root watches its parent without accepting unrelated sibling events.
use super::*;
use notify::event::{CreateKind, DataChange};

#[test]
fn file_roots_follow_creation_replacement_and_parent_recreation() {
    let dir = tempfile::tempdir().unwrap();
    let parent = dir.path().join("source");
    std::fs::create_dir(&parent).unwrap();
    let path = parent.join("names.jsonl");
    let roots = [path.clone()];
    assert_eq!(wanted(&roots).get(&parent), Some(&RecursiveMode::NonRecursive));
    std::fs::write(&path, "{}\n").unwrap();
    assert_eq!(wanted(&roots).get(&parent), Some(&RecursiveMode::NonRecursive));
    let changed = Event::new(EventKind::Modify(ModifyKind::Data(DataChange::Content))).add_path(path.clone());
    assert!(is_change_under(&changed, &roots));
    let unrelated = Event::new(changed.kind).add_path(parent.join("other.jsonl"));
    assert!(!is_change_under(&unrelated, &roots));
    let removed = Event::new(EventKind::Remove(RemoveKind::File)).add_path(path);
    assert!(is_change_under(&removed, &roots));
    // The parent watch survives a file removal; removing the parent itself must rearm it.
    let removed_parent = Event::new(EventKind::Remove(RemoveKind::Folder)).add_path(parent.clone());
    assert!(may_drop_watches(&removed_parent, &roots));
    let recreated = Event::new(EventKind::Create(CreateKind::Folder)).add_path(parent);
    assert!(is_change_under(&recreated, &roots));
}
