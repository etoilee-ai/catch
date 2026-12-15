use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

use catch_domain::{HostEnv, TerminalCommandState as State};
use windows_registry::{CURRENT_USER, Type};

use crate::terminal_command::{Placement, TerminalCommandError, UserPath, add, overview, remove};

/// Keys of the test's own under `HKEY_CURRENT_USER`, standing for the user's environment and the
/// app's key, deleted when the test ends.
struct Registry {
    root: String,
    install: tempfile::TempDir,
}

impl Registry {
    fn new(test: &str) -> Self {
        let root = format!(r"Software\catch-engine-tests\{}-{test}", std::process::id());
        drop(CURRENT_USER.remove_tree(&root));
        let install = tempfile::tempdir().unwrap();
        let cli = install.path().join(r"Catch Test\bin\catch-test.exe");
        fs::create_dir_all(cli.parent().unwrap()).unwrap();
        fs::write(&cli, "").unwrap();
        Self { root, install }
    }

    fn environment(&self) -> String {
        format!(r"{}\Environment", self.root)
    }

    fn app_key(&self) -> String {
        format!(r"{}\Catch Test", self.root)
    }

    fn cli(&self) -> PathBuf {
        self.install.path().join(r"Catch Test\bin\catch-test.exe")
    }

    fn bin(&self) -> String {
        self.cli().parent().unwrap().display().to_string()
    }

    fn user_path(&self) -> UserPath {
        let vars = BTreeMap::from([("LOCALAPPDATA".into(), self.install.path().as_os_str().to_owned())]);
        UserPath::new(
            &self.cli(),
            &self.environment(),
            &self.app_key(),
            &HostEnv { home: PathBuf::new(), vars },
        )
    }

    fn set_path(&self, text: &str) {
        CURRENT_USER.create(self.environment()).unwrap().set_expand_string("Path", text).unwrap();
    }

    /// The `Path` value's type and text.
    fn path(&self) -> Option<(Type, String)> {
        let value = CURRENT_USER.open(self.environment()).ok()?.get_value("Path").ok()?;
        let text = String::from_utf16(value.as_wide()).unwrap();
        Some((value.ty(), text.trim_end_matches('\0').to_owned()))
    }

    fn recorded(&self) -> Option<String> {
        CURRENT_USER.open(self.app_key()).ok()?.get_string("PathEntry").ok()
    }
}

impl Drop for Registry {
    fn drop(&mut self) {
        drop(CURRENT_USER.remove_tree(&self.root));
    }
}

/// Longer than the 1,024 characters of an NSIS string, which a `Path` is often.
fn long_path() -> String {
    let mut path = String::from(r"%USERPROFILE%\bin;;C:\Tools");
    for index in 0..60 {
        path.push_str(&format!(r";C:\Program Files\Some Vendor\Tool {index:02}\bin"));
    }
    assert!(path.len() > 2048);
    path
}

#[test]
fn adds_the_bin_folder_last_and_removes_exactly_that_entry() {
    let registry = Registry::new("adds");
    let user_path = registry.user_path();
    let before = long_path();
    registry.set_path(&before);

    let shown = overview(&user_path, "catch-test");
    assert_eq!(shown.location, registry.bin());
    assert_eq!(shown.state, State::Absent { needs_admin: false });

    add(&user_path).unwrap();
    assert_eq!(registry.path(), Some((Type::ExpandString, format!("{before};{}", registry.bin()))));
    assert_eq!(registry.recorded(), Some(registry.bin()));
    assert_eq!(user_path.state(), State::Added);
    add(&user_path).unwrap();
    assert_eq!(registry.path(), Some((Type::ExpandString, format!("{before};{}", registry.bin()))));

    remove(&user_path).unwrap();
    assert_eq!(registry.path(), Some((Type::ExpandString, before)));
    assert_eq!(registry.recorded(), None);
    assert_eq!(user_path.state(), State::Absent { needs_admin: false });
}

#[test]
fn a_user_without_a_path_gets_one_of_catchs_entry() {
    let registry = Registry::new("none");
    let user_path = registry.user_path();
    add(&user_path).unwrap();
    assert_eq!(registry.path(), Some((Type::ExpandString, registry.bin())));
    remove(&user_path).unwrap();
    assert_eq!(registry.path(), Some((Type::ExpandString, String::new())));
}

#[test]
fn the_users_own_entry_for_the_folder_stays_theirs() {
    let registry = Registry::new("theirs");
    let user_path = registry.user_path();
    let before = r"C:\Tools;%LOCALAPPDATA%\Catch Test\bin\";
    registry.set_path(before);

    assert_eq!(user_path.state(), State::Theirs);
    add(&user_path).unwrap();
    assert!(matches!(remove(&user_path), Err(TerminalCommandError::Changed { .. })));
    assert_eq!(registry.path(), Some((Type::ExpandString, before.to_owned())));
    assert_eq!(registry.recorded(), None);
}

#[test]
fn replaces_its_entry_for_a_folder_the_app_left() {
    let registry = Registry::new("moved");
    let user_path = registry.user_path();
    registry.set_path(r"C:\Tools;C:\Old Place\bin;C:\Last");
    CURRENT_USER.create(registry.app_key()).unwrap().set_string("PathEntry", r"C:\Old Place\bin").unwrap();

    assert_eq!(user_path.state(), State::Moved { needs_admin: false });
    add(&user_path).unwrap();
    assert_eq!(registry.path(), Some((Type::ExpandString, format!(r"C:\Tools;C:\Last;{}", registry.bin()))));
    assert_eq!(registry.recorded(), Some(registry.bin()));
}

#[test]
fn the_users_entry_for_the_folder_is_kept_beside_catchs_for_a_folder_the_app_left() {
    let registry = Registry::new("moved-theirs");
    let user_path = registry.user_path();
    let before = format!(r"C:\Tools;C:\Old Place\bin;{}", registry.bin());
    registry.set_path(&before);
    CURRENT_USER.create(registry.app_key()).unwrap().set_string("PathEntry", r"C:\Old Place\bin").unwrap();

    assert_eq!(user_path.state(), State::Theirs);
    add(&user_path).unwrap();
    assert!(matches!(remove(&user_path), Err(TerminalCommandError::Changed { .. })));
    assert_eq!(registry.path(), Some((Type::ExpandString, before)));
}

#[test]
fn a_path_that_is_not_text_is_left_unchanged() {
    let registry = Registry::new("binary");
    let user_path = registry.user_path();
    let key = CURRENT_USER.create(registry.environment()).unwrap();
    key.set_bytes("Path", Type::Bytes, &[1, 2, 3]).unwrap();

    assert!(
        matches!(user_path.state(), State::Unreadable { path, .. } if path.ends_with(r"\Environment\Path"))
    );
    assert!(matches!(add(&user_path), Err(TerminalCommandError::Failed { .. })));
    assert_eq!(key.get_value("Path").unwrap().ty(), Type::Bytes);
    assert_eq!(&*key.get_value("Path").unwrap(), &[1, 2, 3]);
    assert_eq!(registry.recorded(), None);
}
