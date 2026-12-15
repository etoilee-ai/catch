//! Opening a file the artifacts list shows in its default app, and showing it in Finder or File
//! Explorer (FR-29, FR-19). The request comes from the UI, and opening any path it names would let
//! whatever reaches the UI start programs: only files the list has shown are shown, and of those
//! only types their default apps display are opened, as a page may link an application or a
//! script. Neither action changes the file.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus, Stdio};
use std::sync::{Mutex, MutexGuard, PoisonError};

use catch_domain::{Artifact, HostEnv, SystemText};
use catch_store::{Reader, StoreError};

use crate::folders;

#[derive(Debug, thiserror::Error)]
pub enum OpenError {
    #[error("{0}")]
    Store(#[from] StoreError),
    #[error("{0} is not a file Catch lists")]
    NotListed(String),
    /// The project was merged, excluded or forgotten after the list showing it was read.
    #[error("{0} is no longer a project Catch lists")]
    ProjectNotListed(String),
    /// Its default app may run it rather than display it; it can still be shown in its folder.
    #[error("{0} may be a program, so Catch does not open it")]
    NotOpenable(String),
    /// The file was moved or deleted after the agent wrote it.
    #[error("{0} was moved or deleted")]
    Missing(String),
    /// macOS refuses Catch the protected folder the file is in (ADR-0011).
    #[error("macOS does not let Catch read the folder {0} is in")]
    NotAllowed(String),
    #[error("{path}: {detail}")]
    Io { path: String, detail: SystemText },
    #[error("{program} exited with {status}: {stderr}")]
    LauncherExited { program: &'static str, status: ExitStatus, stderr: String },
    #[error("only macOS protects folders")]
    PrivacySettingsUnavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Action {
    Open,
    Reveal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Os {
    Mac,
    Windows,
    /// Neither platform Catch ships for; what builds and tests run on.
    Other,
}

impl Os {
    pub(crate) fn current() -> Self {
        if cfg!(target_os = "macos") {
            Self::Mac
        } else if cfg!(windows) {
            Self::Windows
        } else {
            Self::Other
        }
    }
}

/// What runs for an action. On Windows the arguments are passed as written: File Explorer reads
/// `/select,` and the quoted path as one argument it parses itself, which the usual quoting of
/// a whole argument breaks.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Launch {
    program: &'static str,
    args: Vec<String>,
    /// File Explorer exits with a failure status even when it did what it was asked.
    check_status: bool,
}

/// The files the artifacts list shows: for each scope listed (all projects, or one project), the
/// artifacts and the files their pages use as its latest listing returned them. The UI can name
/// no other, so checking a request against them needs no reading of pages. A listing replaces
/// the previous one of its scope, so a file a page no longer uses stops being opened. Listings
/// and requests share it from their own threads, and each holds it only to read or record paths,
/// never while a launcher runs.
#[derive(Debug, Default)]
pub struct Shown(Mutex<HashMap<Option<String>, HashSet<String>>>);

impl Shown {
    /// Takes the files of a listing of `project_id` (all projects when `None`).
    pub fn record(&self, project_id: Option<&str>, artifacts: &[Artifact]) {
        let paths = artifacts
            .iter()
            .flat_map(|artifact| {
                std::iter::once(&artifact.path).chain(artifact.references.iter().map(|used| &used.path))
            })
            .cloned()
            .collect();
        self.listings().insert(project_id.map(str::to_owned), paths);
    }

    pub(crate) fn contains(&self, path: &str) -> bool {
        self.listings().values().any(|paths| paths.contains(path))
    }

    /// A panic elsewhere cannot leave a listing half written: each change is one insert.
    fn listings(&self) -> MutexGuard<'_, HashMap<Option<String>, HashSet<String>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Opens a listed file, or one a listed web page uses, in the app the system chooses for it.
pub fn open_artifact(shown: &Shown, host: &HostEnv, path: &str) -> Result<(), OpenError> {
    run(&prepare(shown, path, Action::Open, Os::current(), &host.home)?)
}

/// Shows a listed file, or one a listed web page uses, selected in Finder or File Explorer.
pub fn reveal_artifact(shown: &Shown, host: &HostEnv, path: &str) -> Result<(), OpenError> {
    run(&prepare(shown, path, Action::Reveal, Os::current(), &host.home)?)
}

/// Shows a project's directory selected in Finder or File Explorer (设置 · 来源与项目). The id
/// comes from the UI, so only a directory the project list names, shown or hidden, is shown; it is
/// never opened or changed.
pub fn reveal_project(reader: &Reader, host: &HostEnv, project_id: &str) -> Result<(), OpenError> {
    reveal_observed(host, &listed_project(reader, project_id)?)
}

/// Unclassified conversations (`""`) have no directory to show.
fn listed_project(reader: &Reader, project_id: &str) -> Result<PathBuf, OpenError> {
    let shown = reader.projects()?;
    let hidden = reader.hidden_projects()?;
    if project_id.is_empty() || !shown.iter().chain(&hidden).any(|project| project.id == project_id) {
        return Err(OpenError::ProjectNotListed(project_id.to_owned()));
    }
    Ok(PathBuf::from(project_id))
}

/// The caller has validated that the conversation observed this path; reveal never opens its
/// contents.
pub fn reveal_observed(host: &HostEnv, path: &Path) -> Result<(), OpenError> {
    let shown = Shown::default();
    let path = path.to_string_lossy().into_owned();
    shown.listings().insert(None, [path.clone()].into());
    reveal_artifact(&shown, host, &path)
}

fn prepare(shown: &Shown, path: &str, action: Action, os: Os, home: &Path) -> Result<Launch, OpenError> {
    if !shown.contains(path) {
        return Err(OpenError::NotListed(path.to_owned()));
    }
    let file = PathBuf::from(path);
    present(path, false, home)?;
    if action == Action::Open {
        let displayed = displayed_by_default_app(&file)
            .map_err(|err| OpenError::Io { path: path.to_owned(), detail: (&err).into() })?;
        if !displayed {
            return Err(OpenError::NotOpenable(path.to_owned()));
        }
    }
    Ok(launch(&file, action, os))
}

/// Fails with why `path` cannot be used, where `exists` alone would report every failure as gone:
/// macOS refusing its protected folder (ADR-0011), which System Settings changes; any other
/// refusal, in the system's words; or that it is gone. With `file`, a directory counts as gone.
pub(crate) fn present(path: &str, file: bool, home: &Path) -> Result<(), OpenError> {
    match std::fs::metadata(path) {
        Ok(meta) if !file || meta.is_file() => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::PermissionDenied => {
            Err(unreadable(path, &err, |path| folders::refused_by_macos(path, home)))
        }
        _ => Err(OpenError::Missing(path.to_owned())),
    }
}

/// Why `path` could not be read: macOS refusing its protected folder, which `refused_by_macos`
/// tells, or the system's own words. macOS can let Catch see that a file is there and still
/// refuse to open it, so reading the file is worded as finding it is.
pub(crate) fn unreadable(
    path: &str,
    err: &std::io::Error,
    refused_by_macos: impl FnOnce(&Path) -> bool,
) -> OpenError {
    if err.kind() == std::io::ErrorKind::PermissionDenied && refused_by_macos(Path::new(path)) {
        OpenError::NotAllowed(path.to_owned())
    } else {
        OpenError::Io { path: path.to_owned(), detail: err.into() }
    }
}

/// Opens the part of System Settings where the user lets apps into the folders macOS protects
/// (ADR-0011). Only macOS protects folders, so other systems have nothing to open.
pub fn open_privacy_settings() -> Result<(), OpenError> {
    if Os::current() != Os::Mac {
        return Err(OpenError::PrivacySettingsUnavailable);
    }
    run(&Launch {
        program: "open",
        args: vec!["x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders".into()],
        check_status: true,
    })
}

/// The types opened in their default app: documents, pages, pictures, text, data and source code
/// that no system runs when it is opened. Everything else is only shown in its folder: programs,
/// installers, shell and batch scripts, and scripts an interpreter runs when opened (`.js` and
/// `.vbs` on Windows, `.py` with Python's launcher, `.jsx` with Adobe's ExtendScript).
const OPENED: &[&str] = &[
    "md", "markdown", "txt", "text", "log", "rtf", "pdf", "docx", "pptx", "xlsx", "csv", "tsv", "html",
    "htm", "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "tif", "tiff", "heic", "json", "jsonl", "yaml",
    "yml", "toml", "xml", "css", "scss", "less", "ts", "tsx", "rs", "go", "java", "kt", "swift", "c", "h",
    "cpp", "hpp", "cs", "sql", "vue", "svelte",
];

/// Whether the system's default app for `file` displays it rather than runs it. A link is
/// checked on its own name and on what it leads to, as the system opens the target; an
/// application bundle is a directory and is refused whatever its name. Only a link is resolved:
/// Windows cannot resolve every accessible path (a volume outside its mount manager, some
/// network shares), and an ordinary file is what its own name says.
pub(crate) fn displayed_by_default_app(file: &Path) -> std::io::Result<bool> {
    let target = if std::fs::symlink_metadata(file)?.is_symlink() {
        std::fs::canonicalize(file)?
    } else {
        file.to_owned()
    };
    Ok(opened_type(file) && opened_type(&target) && std::fs::metadata(&target)?.is_file())
}

fn opened_type(path: &Path) -> bool {
    path.extension().is_some_and(|ext| OPENED.contains(&ext.to_string_lossy().to_lowercase().as_str()))
}

pub(crate) fn launch(path: &Path, action: Action, os: Os) -> Launch {
    let path = path.to_string_lossy();
    match (os, action) {
        (Os::Mac, Action::Open) => Launch { program: "open", args: vec![path.into()], check_status: true },
        (Os::Mac, Action::Reveal) => {
            Launch { program: "open", args: vec!["-R".into(), path.into()], check_status: true }
        }
        // Windows paths cannot hold `"`, so quoting needs no escaping. File Explorer selects a file
        // only when given backslashes, and agents may record either separator.
        (Os::Windows, action) => {
            let path = path.replace('/', "\\");
            let arg = match action {
                Action::Open => format!("\"{path}\""),
                Action::Reveal => format!("/select,\"{path}\""),
            };
            Launch { program: "explorer.exe", args: vec![arg], check_status: false }
        }
        (Os::Other, Action::Open) => {
            Launch { program: "xdg-open", args: vec![path.into()], check_status: true }
        }
        (Os::Other, Action::Reveal) => {
            let dir = Path::new(path.as_ref())
                .parent()
                .map_or_else(|| path.to_string(), |d| d.to_string_lossy().into());
            Launch { program: "xdg-open", args: vec![dir], check_status: true }
        }
    }
}

pub(crate) fn run(launch: &Launch) -> Result<(), OpenError> {
    let mut command = Command::new(launch.program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        for arg in &launch.args {
            command.raw_arg(arg);
        }
    }
    #[cfg(not(windows))]
    command.args(&launch.args);
    let output = command
        .stdin(Stdio::null())
        .output()
        .map_err(|err| OpenError::Io { path: launch.program.into(), detail: (&err).into() })?;
    if !launch.check_status || output.status.success() {
        return Ok(());
    }
    Err(OpenError::LauncherExited {
        program: launch.program,
        status: output.status,
        stderr: String::from_utf8_lossy(&output.stderr).trim().to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use catch_domain::{Cursor, Event, FileRole, Fingerprint, HostEnv, ParsedRecord, WriteAction};
    use catch_store::{FileKey, Writer};

    use super::*;
    use crate::artifact;

    fn launch_of(path: &str, action: Action, os: Os) -> (String, Vec<String>, bool) {
        let launch = launch(Path::new(path), action, os);
        (launch.program.to_owned(), launch.args, launch.check_status)
    }

    #[test]
    fn artifact_open_extensions_ui_contract() {
        crate::ui_contract::check_snapshot("artifact-open-extensions.json", &serde_json::json!(OPENED));
    }

    #[test]
    fn each_platform_opens_and_reveals_with_its_own_file_manager() {
        assert_eq!(
            launch_of("/w/a b.md", Action::Open, Os::Mac),
            ("open".into(), vec!["/w/a b.md".into()], true)
        );
        assert_eq!(
            launch_of("/w/a b.md", Action::Reveal, Os::Mac),
            ("open".into(), vec!["-R".into(), "/w/a b.md".into()], true)
        );
        assert_eq!(
            launch_of("C:/Users/me/My Docs/r.md", Action::Open, Os::Windows),
            ("explorer.exe".into(), vec![r#""C:\Users\me\My Docs\r.md""#.into()], false)
        );
        assert_eq!(
            launch_of(r"C:\Users\me\My Docs\r.md", Action::Reveal, Os::Windows),
            ("explorer.exe".into(), vec![r#"/select,"C:\Users\me\My Docs\r.md""#.into()], false)
        );
        assert_eq!(launch_of("/w/r.md", Action::Reveal, Os::Other).1, ["/w"]);
    }

    /// A store with one conversation that wrote `report.md`, `page.html` and `gone.md`; the page
    /// uses a picture, a stylesheet, a script and an application bundle, which are on disk with it.
    fn store(dir: &Path, work: &Path) -> Writer {
        let mut writer = Writer::open(dir).unwrap();
        let wrote = |name: &str| ParsedRecord {
            session_id: Some("s1".into()),
            at: Some(10),
            events: vec![Event::FileWritten {
                path: work.join(name).to_string_lossy().into_owned(),
                action: WriteAction::Created,
            }],
            ..Default::default()
        };
        let records = [wrote("report.md"), wrote("page.html"), wrote("gone.md")];
        let cursor = Cursor {
            offset: 1,
            fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
            size: 1,
            modified: 0,
            compressed: false,
        };
        let lines = vec!["{}".to_owned(); records.len()];
        writer
            .append(FileKey { agent: "claude-code", path: "/s1.jsonl" }, FileRole::Main, &cursor, &lines, 1)
            .unwrap();
        for work_item in writer.reader().pending_index_work().unwrap() {
            let parsed: Vec<(u64, ParsedRecord)> =
                (work_item.from_seq..).zip(records.iter().cloned()).collect();
            let next = work_item.from_seq + parsed.len() as u64;
            writer.apply_index(&work_item, &parsed, next).unwrap();
        }
        std::fs::write(work.join("report.md"), "# Report").unwrap();
        std::fs::write(
            work.join("page.html"),
            r#"<link rel="stylesheet" href="style.css"><img src="chart.png"><script src="cart.js"></script>
               <script src="panel.jsx"></script>
               <a href="Helper.app">x</a>"#,
        )
        .unwrap();
        std::fs::write(work.join("style.css"), "").unwrap();
        std::fs::write(work.join("cart.js"), "").unwrap();
        std::fs::write(work.join("panel.jsx"), "").unwrap();
        std::fs::write(work.join("chart.png"), "").unwrap();
        std::fs::create_dir(work.join("Helper.app")).unwrap();
        writer
    }

    #[test]
    fn only_listed_files_that_still_exist_are_opened() {
        let (data, work) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let writer = store(data.path(), work.path());
        let host = HostEnv { home: work.path().to_path_buf(), vars: Default::default() };
        let path = |name: &str| work.path().join(name).to_string_lossy().into_owned();
        let shown = Shown::default();
        shown.record(None, &artifact::artifacts(writer.reader(), &host, None, &[]).unwrap());
        let prepared = |name: &str| prepare(&shown, &path(name), Action::Open, Os::Mac, Path::new("/home/u"));
        let revealed =
            |name: &str| prepare(&shown, &path(name), Action::Reveal, Os::Mac, Path::new("/home/u"));

        assert_eq!(prepared("report.md").unwrap().args, [path("report.md")]);
        assert!(prepared("chart.png").is_ok(), "a picture a listed page uses can be opened too");
        assert!(prepared("style.css").is_ok(), "so can its stylesheet");
        assert!(matches!(prepared("gone.md"), Err(OpenError::Missing(_))));
        std::fs::write(work.path().join("other.txt"), "").unwrap();
        assert!(matches!(prepared("other.txt"), Err(OpenError::NotListed(_))));
        assert!(matches!(revealed("other.txt"), Err(OpenError::NotListed(_))));
        let before_listing =
            prepare(&Shown::default(), &path("report.md"), Action::Open, Os::Mac, Path::new("/home/u"));
        assert!(matches!(before_listing, Err(OpenError::NotListed(_))), "only what the list showed");

        // Another project's listing leaves this one's files; a new listing of all projects drops
        // a picture the page no longer uses.
        shown.record(Some("/elsewhere"), &[]);
        assert!(prepared("chart.png").is_ok());
        std::fs::write(work.path().join("page.html"), r#"<link rel="stylesheet" href="style.css">"#).unwrap();
        shown.record(None, &artifact::artifacts(writer.reader(), &host, None, &[]).unwrap());
        assert!(matches!(prepared("chart.png"), Err(OpenError::NotListed(_))));
        assert!(prepared("style.css").is_ok());
    }

    #[test]
    fn only_a_listed_project_directory_is_shown() {
        use crate::test_support::{add, dir, engine};
        let (data, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, b) = (dir(home.path(), "a"), dir(home.path(), "b"));
        let mut engine = engine(data.path(), home.path());
        add(&mut engine.store, &[("s1", a.as_path()), ("s2", b.as_path()), ("s3", home.path())]);
        engine.sync().unwrap();
        let (a_id, b_id) = (a.to_string_lossy().into_owned(), b.to_string_lossy().into_owned());
        let edit = catch_domain::ProjectEdit { hidden: true, ..Default::default() };
        engine.edit(|admitted| admitted.edit_project(&b_id, &edit)).unwrap();

        assert_eq!(listed_project(engine.reader(), &a_id).unwrap(), a);
        assert_eq!(listed_project(engine.reader(), &b_id).unwrap(), b, "a hidden project too");
        let not_listed =
            |id: &str| matches!(listed_project(engine.reader(), id), Err(OpenError::ProjectNotListed(_)));
        assert!(not_listed(""), "unclassified conversations have no directory");
        assert!(not_listed(&home.path().to_string_lossy()), "nor does a directory no project is");
    }

    #[test]
    fn what_a_page_links_that_could_run_is_only_shown_in_its_folder() {
        let (data, work) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let writer = store(data.path(), work.path());
        let host = HostEnv { home: work.path().to_path_buf(), vars: Default::default() };
        let path = |name: &str| work.path().join(name).to_string_lossy().into_owned();
        let shown = Shown::default();
        shown.record(None, &artifact::artifacts(writer.reader(), &host, None, &[]).unwrap());
        let prepared = |name: &str| prepare(&shown, &path(name), Action::Open, Os::Mac, Path::new("/home/u"));
        let revealed =
            |name: &str| prepare(&shown, &path(name), Action::Reveal, Os::Mac, Path::new("/home/u"));

        for name in ["cart.js", "panel.jsx", "Helper.app"] {
            assert!(matches!(prepared(name), Err(OpenError::NotOpenable(_))), "{name}");
            assert!(revealed(name).is_ok(), "{name}");
        }
        // A link named like a picture opens what it leads to, so that decides.
        #[cfg(unix)]
        {
            std::fs::remove_file(work.path().join("chart.png")).unwrap();
            std::os::unix::fs::symlink(work.path().join("cart.js"), work.path().join("chart.png")).unwrap();
            assert!(matches!(prepared("chart.png"), Err(OpenError::NotOpenable(_))));
        }
    }

    #[test]
    fn a_read_macos_refuses_after_the_file_was_found_is_worded_as_its_refusal() {
        let refused = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        let file = "/Users/me/Downloads/qa.md";
        assert!(matches!(unreadable(file, &refused, |_| true), OpenError::NotAllowed(_)));
        // A refusal macOS did not make keeps the system's words, and only a refusal asks.
        assert!(matches!(unreadable(file, &refused, |_| false), OpenError::Io { .. }));
        let broken = std::io::Error::from(std::io::ErrorKind::InvalidData);
        assert!(matches!(unreadable(file, &broken, |_| unreachable!()), OpenError::Io { .. }));
    }

    #[cfg(unix)]
    #[test]
    fn a_file_s_own_permissions_are_not_macos_refusing_its_folder() {
        use std::os::unix::fs::PermissionsExt;

        let home = tempfile::tempdir().unwrap();
        let locked = home.path().join("code").join("locked");
        std::fs::create_dir_all(&locked).unwrap();
        let file = locked.join("report.md");
        std::fs::write(&file, "# Report").unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
        let result = present(&file.to_string_lossy(), true, home.path());
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
        // A superuser reads through permissions, so there is no refusal to word.
        if result.is_ok() {
            return;
        }
        // The system's own words, with no advice about System Settings that cannot help.
        assert!(matches!(result, Err(OpenError::Io { .. })), "{result:?}");
    }
}
