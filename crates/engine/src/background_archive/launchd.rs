use std::io;
use std::path::Path;
use std::process::{Command, Output};

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Authorization {
    #[default]
    Enabled,
    RequiresApproval,
    NotRegistered,
    NotFound,
}

pub(super) trait Runner {
    fn authorization(&self, plist: &Path) -> io::Result<Authorization>;
    fn loaded(&self, label: &str) -> io::Result<bool>;
    fn unload(&self, label: &str) -> io::Result<()>;
    fn load(&self, plist: &Path) -> io::Result<()>;
}

pub(super) struct System;

impl System {
    fn command() -> Command {
        // A temporary HOME cannot isolate launchctl: the GUI domain belongs to the login.
        if catch_source::TEST_ISOLATION_ENABLED {
            panic!("tests must inject a fake background task runner (docs/testing.md)");
        }
        Command::new("/bin/launchctl")
    }

    fn domain() -> String {
        #[cfg(unix)]
        return format!("gui/{}", rustix::process::geteuid().as_raw());
        #[cfg(not(unix))]
        unreachable!("launchd requires macOS")
    }

    fn run(action: &str, target: &str) -> io::Result<Output> {
        Self::command().args([action, target]).output()
    }
}

impl Runner for System {
    fn authorization(&self, plist: &Path) -> io::Result<Authorization> {
        authorization(plist)
    }

    fn loaded(&self, label: &str) -> io::Result<bool> {
        let output = Self::run("print", &format!("{}/{label}", Self::domain()))?;
        // launchctl uses ESRCH or its service-not-found code across macOS releases. Confirm the
        // GUI domain exists before treating either as absence of this particular service.
        if matches!(output.status.code(), Some(3 | 113)) {
            checked(&Self::run("print", &Self::domain())?)?;
            return Ok(false);
        }
        checked(&output)?;
        Ok(true)
    }

    fn unload(&self, label: &str) -> io::Result<()> {
        checked(&Self::run("bootout", &format!("{}/{label}", Self::domain()))?)
    }

    fn load(&self, plist: &Path) -> io::Result<()> {
        checked(&Self::command().args(["bootstrap", &Self::domain()]).arg(plist).output()?)
    }
}

fn checked(output: &Output) -> io::Result<()> {
    if output.status.success() {
        return Ok(());
    }
    Err(io::Error::other(format!(
        "launchd operation failed ({}): {}",
        output.status,
        String::from_utf8_lossy(&output.stderr)
    )))
}

fn xml(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

pub(super) fn plist(helper: &Path, label: &str, identifier: &str) -> io::Result<String> {
    let helper = helper.to_str().ok_or_else(|| io::Error::other("the app path is not UTF-8"))?;
    if helper.chars().any(char::is_control) {
        return Err(io::Error::other("the app path has control characters"));
    }
    Ok(format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>{}</string>
<key>ProgramArguments</key><array><string>{}</string></array>
<key>AssociatedBundleIdentifiers</key><array><string>{}</string></array>
<key>RunAtLoad</key><true/>
<key>StartInterval</key><integer>21600</integer>
<key>ProcessType</key><string>Background</string>
<key>LowPriorityIO</key><true/>
</dict></plist>
"#,
        xml(label),
        xml(helper),
        xml(identifier)
    ))
}

#[cfg(target_os = "macos")]
pub(super) fn supported() -> bool {
    objc2::available!(macos = 13.0)
}

#[cfg(not(target_os = "macos"))]
pub(super) fn supported() -> bool {
    false
}

/// Opens the system's Login Items pane without changing the user's authorization.
#[allow(unsafe_code)]
pub fn open_login_items() -> io::Result<()> {
    #[cfg(target_os = "macos")]
    if supported() {
        // SAFETY: The class and selector are available starting with macOS 13, checked above.
        unsafe { objc2_service_management::SMAppService::openSystemSettingsLoginItems() };
        return Ok(());
    }
    Err(io::Error::new(io::ErrorKind::Unsupported, "background collection requires macOS 13 or later"))
}

#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
fn authorization(plist: &Path) -> io::Result<Authorization> {
    use objc2_foundation::NSURL;
    use objc2_service_management::{SMAppService, SMAppServiceStatus};
    if !supported() {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "background collection requires macOS 13 or later",
        ));
    }
    let url =
        NSURL::from_file_path(plist).ok_or_else(|| io::Error::other("invalid LaunchAgent plist path"))?;
    // SAFETY: SMAppService and this selector exist on macOS 13+, checked above. The retained
    // file URL stays alive for the call, which only queries the legacy plist's authorization.
    let status = unsafe { SMAppService::statusForLegacyURL(&url) };
    match status {
        SMAppServiceStatus::Enabled => Ok(Authorization::Enabled),
        SMAppServiceStatus::RequiresApproval => Ok(Authorization::RequiresApproval),
        SMAppServiceStatus::NotRegistered => Ok(Authorization::NotRegistered),
        SMAppServiceStatus::NotFound => Ok(Authorization::NotFound),
        _ => Err(io::Error::other(format!("unknown background authorization status: {}", status.0))),
    }
}

#[cfg(not(target_os = "macos"))]
fn authorization(_: &Path) -> io::Result<Authorization> {
    Err(io::Error::new(io::ErrorKind::Unsupported, "background collection requires macOS 13 or later"))
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn legacy_authorization_can_be_queried_without_registering_a_job() {
    if !supported() {
        return;
    }
    let directory = tempfile::tempdir().unwrap();
    let status = authorization(&directory.path().join("missing.plist")).unwrap();
    assert!(matches!(status, Authorization::NotFound | Authorization::NotRegistered));
}

#[test]
#[should_panic(expected = "tests must inject a fake background task runner")]
fn tests_cannot_construct_a_live_launchctl_command() {
    let _ = System::command();
}
