use std::cell::RefCell;
use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};

use catch_domain::TerminalCommandState as State;

use crate::terminal_command::{
    Administrator, Change, Granted, Links, Placement, TerminalCommandError, add, overview, remove,
};

const COMMAND: &str = "catch-test";

/// Makes each change itself, as the user, and keeps what it was asked; or refuses as a user who
/// closes the password dialog or as a failing `osascript` would.
struct Admin {
    answer: Answer,
    asked: RefCell<Vec<String>>,
}

#[derive(Clone, Copy)]
enum Answer {
    Grant,
    Cancel,
    Fail,
}

impl Admin {
    fn answering(answer: Answer) -> Self {
        Self { answer, asked: RefCell::default() }
    }

    fn asked(&self) -> Vec<String> {
        self.asked.borrow().clone()
    }
}

impl Administrator for &Admin {
    fn make(&self, change: Change<'_>) -> Result<Granted, TerminalCommandError> {
        self.asked.borrow_mut().push(format!("{change:?}"));
        match self.answer {
            Answer::Cancel => return Ok(Granted::Cancelled),
            Answer::Fail => {
                return Err(TerminalCommandError::Failed {
                    path: "osascript".into(),
                    detail: catch_domain::SystemText::verbatim("refused"),
                });
            }
            Answer::Grant => {}
        }
        match change {
            Change::Link { dir, target, link } => {
                fs::create_dir_all(dir).unwrap();
                as_owner(dir, || symlink(target, link).unwrap());
            }
            Change::Relink { target, link } => as_owner(link.parent().unwrap(), || {
                fs::remove_file(link).unwrap();
                symlink(target, link).unwrap();
            }),
            Change::Unlink { link } => as_owner(link.parent().unwrap(), || fs::remove_file(link).unwrap()),
        }
        Ok(Granted::Done)
    }
}

/// Runs `change` with `dir` writable, as an administrator could, and leaves it as it was.
fn as_owner(dir: &Path, change: impl FnOnce()) {
    let before = fs::metadata(dir).unwrap().permissions();
    fs::set_permissions(dir, fs::Permissions::from_mode(0o755)).unwrap();
    change();
    fs::set_permissions(dir, before).unwrap();
}

/// An app bundle with its CLI, the directory the link goes in and the channel's data directory.
struct Mac {
    root: tempfile::TempDir,
}

impl Mac {
    fn new() -> Self {
        let mac = Self { root: tempfile::tempdir().unwrap() };
        for dir in [mac.dir(), mac.data()] {
            fs::create_dir_all(dir).unwrap();
        }
        mac.install_app("Catch Test.app");
        mac
    }

    fn install_app(&self, name: &str) -> PathBuf {
        let cli =
            self.root.path().join("Applications").join(name).join("Contents/Resources/bin").join(COMMAND);
        fs::create_dir_all(cli.parent().unwrap()).unwrap();
        fs::write(&cli, "#!/bin/sh\n").unwrap();
        cli
    }

    fn cli(&self) -> PathBuf {
        self.root.path().join("Applications/Catch Test.app/Contents/Resources/bin").join(COMMAND)
    }

    fn dir(&self) -> PathBuf {
        self.root.path().join("usr/local/bin")
    }

    fn data(&self) -> PathBuf {
        self.root.path().join("data")
    }

    fn link(&self) -> PathBuf {
        self.dir().join(COMMAND)
    }

    fn links<'a>(&self, cli: &Path, admin: &'a Admin) -> Links<&'a Admin> {
        Links::new(COMMAND, cli, &self.dir(), &self.data(), admin)
    }

    fn record(&self) -> PathBuf {
        self.data().join("terminal-command.json")
    }
}

#[test]
fn adds_a_link_to_the_apps_cli_and_removes_only_that_link() {
    let mac = Mac::new();
    let admin = Admin::answering(Answer::Grant);
    let links = mac.links(&mac.cli(), &admin);

    let shown = overview(&links, COMMAND);
    assert!(shown.cli_included);
    assert_eq!(shown.location, mac.link().display().to_string());
    assert_eq!(shown.state, State::Absent { needs_admin: false });

    add(&links).unwrap();
    assert_eq!(fs::read_link(mac.link()).unwrap(), mac.cli());
    assert_eq!(links.state(), State::Added);
    // Adding again changes nothing.
    add(&links).unwrap();
    assert_eq!(links.state(), State::Added);

    remove(&links).unwrap();
    assert!(fs::symlink_metadata(mac.link()).is_err());
    assert!(!mac.record().exists(), "nothing of Catch's is left to record");
    assert_eq!(links.state(), State::Absent { needs_admin: false });
    assert!(admin.asked().is_empty(), "the user can write the directory, so no administrator is asked");
}

#[test]
fn leaves_the_users_own_link_to_the_command_and_anything_else_of_its_name() {
    let mac = Mac::new();
    let admin = Admin::answering(Answer::Grant);
    let links = mac.links(&mac.cli(), &admin);

    // The user linked the command themselves, through a link of their own.
    let theirs = mac.root.path().join("my-catch");
    symlink(mac.cli(), &theirs).unwrap();
    symlink(&theirs, mac.link()).unwrap();
    assert_eq!(links.state(), State::Theirs);
    add(&links).unwrap();
    assert!(matches!(remove(&links), Err(TerminalCommandError::Changed { .. })));
    assert_eq!(fs::read_link(mac.link()).unwrap(), theirs);
    assert!(!mac.record().exists());

    // Another program of the same name, as a file or as a link elsewhere.
    fs::remove_file(mac.link()).unwrap();
    fs::write(mac.link(), "another program").unwrap();
    assert_eq!(links.state(), State::Taken);
    assert!(matches!(add(&links), Err(TerminalCommandError::Changed { .. })));
    assert!(matches!(remove(&links), Err(TerminalCommandError::Changed { .. })));
    assert_eq!(fs::read_to_string(mac.link()).unwrap(), "another program");

    fs::remove_file(mac.link()).unwrap();
    symlink("/opt/elsewhere/catch-test", mac.link()).unwrap();
    assert_eq!(links.state(), State::Taken);
    assert!(matches!(add(&links), Err(TerminalCommandError::Changed { .. })));
    assert_eq!(fs::read_link(mac.link()).unwrap(), Path::new("/opt/elsewhere/catch-test"));
    assert!(!mac.record().exists());
    assert!(admin.asked().is_empty());
}

#[test]
fn a_link_catch_made_and_the_user_replaced_is_theirs() {
    let mac = Mac::new();
    let admin = Admin::answering(Answer::Grant);
    let links = mac.links(&mac.cli(), &admin);
    add(&links).unwrap();

    fs::remove_file(mac.link()).unwrap();
    symlink("/opt/elsewhere/catch-test", mac.link()).unwrap();
    assert_eq!(links.state(), State::Taken);
    assert!(matches!(remove(&links), Err(TerminalCommandError::Changed { .. })));
    assert_eq!(fs::read_link(mac.link()).unwrap(), Path::new("/opt/elsewhere/catch-test"));
}

#[test]
fn repairs_its_link_after_the_app_moved() {
    let mac = Mac::new();
    let admin = Admin::answering(Answer::Grant);
    add(&mac.links(&mac.cli(), &admin)).unwrap();

    let moved = mac.install_app("Moved/Catch Test.app");
    fs::remove_dir_all(mac.root.path().join("Applications/Catch Test.app")).unwrap();
    let links = mac.links(&moved, &admin);
    assert_eq!(links.state(), State::Moved { needs_admin: false });

    add(&links).unwrap();
    assert_eq!(fs::read_link(mac.link()).unwrap(), moved);
    assert_eq!(links.state(), State::Added);
    remove(&links).unwrap();
    assert!(fs::symlink_metadata(mac.link()).is_err());
}

#[test]
fn asks_for_an_administrator_where_the_user_cannot_write() {
    let mac = Mac::new();
    // As on a new Mac with Apple silicon, the directory does not exist yet.
    fs::remove_dir(mac.dir()).unwrap();

    let cancelled = Admin::answering(Answer::Cancel);
    let links = mac.links(&mac.cli(), &cancelled);
    assert_eq!(links.state(), State::Absent { needs_admin: true });
    add(&links).unwrap();
    assert_eq!(cancelled.asked().len(), 1);
    assert!(!mac.dir().exists());
    assert!(!mac.record().exists(), "a link the user did not let Catch make is not recorded");

    let failing = Admin::answering(Answer::Fail);
    assert!(matches!(add(&mac.links(&mac.cli(), &failing)), Err(TerminalCommandError::Failed { .. })));
    assert!(!mac.record().exists());

    let granted = Admin::answering(Answer::Grant);
    let links = mac.links(&mac.cli(), &granted);
    add(&links).unwrap();
    assert_eq!(
        granted.asked(),
        [format!("{:?}", Change::Link { dir: &mac.dir(), target: &mac.cli(), link: &mac.link() })]
    );
    assert_eq!(fs::read_link(mac.link()).unwrap(), mac.cli());
    assert_eq!(links.state(), State::Added);
}

#[test]
fn removing_as_an_administrator_keeps_the_record_until_the_link_is_gone() {
    let mac = Mac::new();
    let granted = Admin::answering(Answer::Grant);
    add(&mac.links(&mac.cli(), &granted)).unwrap();
    fs::set_permissions(mac.dir(), fs::Permissions::from_mode(0o555)).unwrap();
    // Root may write anywhere: the case needs a user who cannot.
    if rustix::fs::access(mac.dir(), rustix::fs::Access::WRITE_OK).is_ok() {
        return fs::set_permissions(mac.dir(), fs::Permissions::from_mode(0o755)).unwrap();
    }

    let cancelled = Admin::answering(Answer::Cancel);
    let links = mac.links(&mac.cli(), &cancelled);
    assert_eq!(links.state(), State::Added);
    remove(&links).unwrap();
    assert_eq!(links.state(), State::Added);

    let links = mac.links(&mac.cli(), &granted);
    remove(&links).unwrap();
    assert!(fs::symlink_metadata(mac.link()).is_err());
    assert!(!mac.record().exists());
    assert_eq!(links.state(), State::Absent { needs_admin: true });
    fs::set_permissions(mac.dir(), fs::Permissions::from_mode(0o755)).unwrap();
}

#[test]
fn a_record_that_cannot_be_read_leaves_the_link_alone() {
    let mac = Mac::new();
    let admin = Admin::answering(Answer::Grant);
    let links = mac.links(&mac.cli(), &admin);
    add(&links).unwrap();
    fs::remove_file(mac.record()).unwrap();
    fs::create_dir(mac.record()).unwrap();

    let record = mac.record().display().to_string();
    assert!(matches!(links.state(), State::Unreadable { path, .. } if path == record));
    assert!(matches!(remove(&links), Err(TerminalCommandError::Failed { path, .. }) if path == record));
    assert_eq!(fs::read_link(mac.link()).unwrap(), mac.cli());
}

#[test]
fn a_build_without_the_cli_offers_nothing_to_add() {
    let mac = Mac::new();
    let admin = Admin::answering(Answer::Grant);
    let missing = mac.root.path().join("Applications/Other.app/Contents/Resources/bin").join(COMMAND);
    let links = mac.links(&missing, &admin);

    let shown = overview(&links, COMMAND);
    assert!(!shown.cli_included);
    assert_eq!(shown.state, State::Absent { needs_admin: false });
    assert!(matches!(add(&links), Err(TerminalCommandError::NotIncluded)));
    assert!(fs::symlink_metadata(mac.link()).is_err());
}
