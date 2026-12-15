use super::*;
use crate::markdown_library::{Document, Library};

fn manifest(data: &Path) -> Library {
    let mut lib = Library { root: data.join("sessions"), ..Default::default() };
    lib.entries.insert(
        "a".into(),
        Document {
            inputs: String::new(),
            suggested: None,
            title: String::new(),
            project: "project".into(),
            relative: "project/a.md".into(),
            digest: String::new(),
        },
    );
    lib.save(data).unwrap();
    lib
}

#[test]
fn unchanged_manifest_shares_a_parsed_index_and_atomic_changes_reload_it() {
    let temp = tempfile::tempdir().unwrap();
    let mut lib = manifest(temp.path());
    let mut cache = Cache(None);
    let first = cache.read(temp.path()).unwrap();
    assert_eq!(first.by_folder[Path::new("project")], ["a"]);
    for _ in 0..20 {
        assert!(Arc::ptr_eq(&first, &cache.read(temp.path()).unwrap()));
    }
    lib.entries.clear();
    lib.save(temp.path()).unwrap();
    let next = cache.read(temp.path()).unwrap();
    assert!(!Arc::ptr_eq(&first, &next));
    assert!(next.by_folder.is_empty());
}

#[test]
fn profile_switches_and_failed_reads_never_reuse_another_snapshot() {
    let one = tempfile::tempdir().unwrap();
    let two = tempfile::tempdir().unwrap();
    manifest(one.path());
    manifest(two.path());
    let mut cache = Cache(None);
    let first = cache.read(one.path()).unwrap();
    let second = cache.read(two.path()).unwrap();
    assert!(!Arc::ptr_eq(&first, &second));
    assert_ne!(first.library.root, second.library.root);
    fs::remove_file(two.path().join(MANIFEST)).unwrap();
    assert!(cache.read(two.path()).is_err());
    fs::write(two.path().join(MANIFEST), "invalid manifest").unwrap();
    assert!(cache.read(two.path()).is_err());
}
