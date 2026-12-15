//! Windows: the CLI's `bin\` folder, which holds only the command (ADR-0015 §1), as an entry of the
//! user's `Path` (`HKEY_CURRENT_USER\Environment`), which needs no administrator. Programs started
//! afterwards find the command once the change is announced; ones already running keep the `Path`
//! they started with. Catch records the entry it adds under the app's own key, where the
//! uninstaller reads it to remove the entry too.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};

use catch_domain::{BuildChannel, HostEnv, SystemText, TerminalCommandState};
use windows_registry::{CURRENT_USER, Key, Type};

use super::path_entries::{self, Found, entry_for, with, without};
use super::{Placement, TerminalCommandError, Unread, changed};

const PATH: &str = "Path";
/// The value under the app's key that holds the entry Catch added, exactly as written.
const RECORD: &str = "PathEntry";

pub struct UserPath {
    cli: PathBuf,
    bin: PathBuf,
    entry: String,
    environment: String,
    app_key: String,
    vars: BTreeMap<OsString, OsString>,
    announce: bool,
}

/// The user's `Path` as read: its text and whether its `%NAME%` references are expanded.
struct PathValue {
    text: String,
    ty: Type,
}

impl PathValue {
    fn expands(&self) -> bool {
        self.ty == Type::ExpandString
    }
}

impl UserPath {
    /// The user's own `Path`, and the app's key the installer made: `Software\<manufacturer>\<product
    /// name>`, the manufacturer being the second part of the identifier, as Tauri's installer
    /// derives it.
    pub fn system(cli: &Path, channel: BuildChannel, host: &HostEnv) -> Self {
        let manufacturer = channel.identifier().split('.').nth(1).expect("identifiers are reverse domains");
        let app_key = format!(r"Software\{manufacturer}\{}", channel.product_name());
        Self { announce: true, ..Self::new(cli, "Environment", &app_key, host) }
    }

    /// `environment` and `app_key` are keys under `HKEY_CURRENT_USER`; the change is not announced.
    pub fn new(cli: &Path, environment: &str, app_key: &str, host: &HostEnv) -> Self {
        let bin = cli.parent().expect("the CLI is a file in the app's bin folder").to_owned();
        Self {
            cli: cli.to_owned(),
            entry: entry_for(&bin),
            bin,
            environment: environment.to_owned(),
            app_key: app_key.to_owned(),
            vars: host.vars.clone(),
            announce: false,
        }
    }

    fn found(&self) -> Result<(PathValue, Found), Unread> {
        let path = self.read_path()?;
        let recorded = self.recorded()?;
        let vars = path.expands().then_some(&self.vars);
        let found = path_entries::found(&path.text, recorded.as_deref(), &self.entry, &self.bin, vars);
        Ok((path, found))
    }

    fn read_path(&self) -> Result<PathValue, Unread> {
        let unread = |error: io::Error| Unread { path: self.path_name(), detail: SystemText::of(&error) };
        let value = match open(&self.environment).and_then(|key| io(key.get_value(PATH))) {
            // A user who never set one has none; Windows makes it as expandable text.
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(PathValue { text: String::new(), ty: Type::ExpandString });
            }
            value => value.map_err(unread)?,
        };
        let ty = value.ty();
        if !matches!(ty, Type::String | Type::ExpandString) {
            return Err(unread(io::Error::new(
                io::ErrorKind::InvalidData,
                format!("Path is {ty:?}, not text"),
            )));
        }
        let wide = value.as_wide();
        let end = wide.iter().rposition(|unit| *unit != 0).map_or(0, |last| last + 1);
        let text = String::from_utf16(&wide[..end])
            .map_err(|error| unread(io::Error::new(io::ErrorKind::InvalidData, error)))?;
        Ok(PathValue { text, ty })
    }

    fn write_path(&self, text: &str, ty: Type) -> Result<(), TerminalCommandError> {
        let written = io(CURRENT_USER.create(&self.environment).and_then(|key| match ty {
            Type::String => key.set_string(PATH, text),
            _ => key.set_expand_string(PATH, text),
        }));
        written.map_err(|error| failed(self.path_name(), &error))?;
        if self.announce {
            announce();
        }
        Ok(())
    }

    fn recorded(&self) -> Result<Option<String>, Unread> {
        let unread = |error: io::Error| Unread { path: self.record_name(), detail: SystemText::of(&error) };
        match open(&self.app_key).and_then(|key| io(key.get_string(RECORD))) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            recorded => recorded.map(Some).map_err(unread),
        }
    }

    fn write_record(&self, entry: Option<&str>) -> Result<(), TerminalCommandError> {
        let written = match entry {
            Some(entry) => {
                io(CURRENT_USER.create(&self.app_key).and_then(|key| key.set_string(RECORD, entry)))
            }
            // Removing a value needs a handle opened for writing; `open` reads only.
            None => match io(CURRENT_USER
                .options()
                .write()
                .open(&self.app_key)
                .and_then(|key| key.remove_value(RECORD)))
            {
                Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
                removed => removed,
            },
        };
        written.map_err(|error| failed(self.record_name(), &error))
    }

    /// Records the entry before writing it, so an entry Catch adds is never left unrecorded, and
    /// puts the earlier record back when the `Path` cannot be written.
    fn record_then_write(
        &self,
        text: &str,
        ty: Type,
        before: Option<&str>,
    ) -> Result<(), TerminalCommandError> {
        self.write_record(Some(&self.entry))?;
        self.write_path(text, ty).inspect_err(|_| drop(self.write_record(before)))
    }

    fn path_name(&self) -> String {
        format!(r"HKEY_CURRENT_USER\{}\{PATH}", self.environment)
    }

    fn record_name(&self) -> String {
        format!(r"HKEY_CURRENT_USER\{}\{RECORD}", self.app_key)
    }
}

impl Placement for UserPath {
    fn cli(&self) -> &Path {
        &self.cli
    }

    fn location(&self) -> String {
        self.entry.clone()
    }

    fn state(&self) -> TerminalCommandState {
        match self.found() {
            Err(unread) => unread.into(),
            Ok((_, Found::Absent)) => TerminalCommandState::Absent { needs_admin: false },
            Ok((_, Found::Catchs)) => TerminalCommandState::Added,
            Ok((_, Found::Moved(_))) => TerminalCommandState::Moved { needs_admin: false },
            Ok((_, Found::Theirs)) => TerminalCommandState::Theirs,
        }
    }

    fn add(&self) -> Result<(), TerminalCommandError> {
        let (path, found) = self.found()?;
        match found {
            Found::Catchs | Found::Theirs => Ok(()),
            Found::Absent => self.record_then_write(&with(&path.text, &self.entry), path.ty, None),
            Found::Moved(before) => {
                let text = with(&without(&path.text, &before), &self.entry);
                self.record_then_write(&text, path.ty, Some(&before))
            }
        }
    }

    fn remove(&self) -> Result<(), TerminalCommandError> {
        let (path, found) = self.found()?;
        let added = match found {
            // A record left of an entry that is gone.
            Found::Absent => return self.write_record(None),
            Found::Theirs => return Err(changed(Path::new(&self.path_name()))),
            Found::Catchs => self.entry.clone(),
            Found::Moved(entry) => entry,
        };
        self.write_path(&without(&path.text, &added), path.ty)?;
        self.write_record(None)
    }
}

fn open(key: &str) -> io::Result<Key> {
    io(CURRENT_USER.open(key))
}

/// The registry's errors carry a Win32 error inside an HRESULT, of which `io::ErrorKind` knows
/// nothing; taken out, a missing key or value is `NotFound`, and the system's words are the code's.
fn io<T>(result: windows_registry::Result<T>) -> io::Result<T> {
    result.map_err(|error| {
        let code = error.code().0.cast_unsigned();
        if code & 0xFFFF_0000 == 0x8007_0000 {
            io::Error::from_raw_os_error((code & 0xFFFF).cast_signed())
        } else {
            io::Error::from(error)
        }
    })
}

fn failed(path: String, error: &io::Error) -> TerminalCommandError {
    TerminalCommandError::Failed { path, detail: SystemText::of(error) }
}

/// Tells running programs that the environment changed, so Explorer, and programs started from it
/// afterwards, read the new `Path`. A window that does not answer is skipped.
#[allow(unsafe_code)]
fn announce() {
    use windows::Win32::Foundation::{LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        HWND_BROADCAST, SMTO_ABORTIFHUNG, SendMessageTimeoutW, WM_SETTINGCHANGE,
    };

    let area = windows::core::w!("Environment");
    // SAFETY: `area` is a static, NUL-terminated string, valid for as long as any window reads it.
    unsafe {
        SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            WPARAM(0),
            LPARAM(area.as_ptr() as isize),
            SMTO_ABORTIFHUNG,
            5000,
            None,
        )
    };
}
