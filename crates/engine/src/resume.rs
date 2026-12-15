//! Reopens a conversation in its agent, in a terminal (FR-17, NFR-11). Starting processes is engine
//! work; the desktop shell only forwards here.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use catch_domain::{HostEnv, ResumeFailure, Terminal};
use catch_source::{ResumeCommand, SourceAdapter, cli};
use catch_store::{Reader, StoreError};

mod launcher;
use launcher::launcher;

/// How long the user's shell may take to say whether it finds the agent's command. A shell whose
/// startup files wait for input never answers; the terminal then shows its own error.
const SHELL_ANSWER: Duration = Duration::from_secs(5);

#[derive(Debug, thiserror::Error)]
pub enum ResumeError {
    /// Something the user can act on.
    #[error("cannot reopen the conversation: {0}")]
    Cannot(ResumeFailure),
    #[error("{agent} has no conversation {session_id}")]
    UnknownSession { agent: String, session_id: String },
    #[error(transparent)]
    Store(#[from] StoreError),
}

/// The terminal used until the user picks one.
pub fn default_terminal() -> Terminal {
    if cfg!(windows) { Terminal::WindowsTerminalPowershell } else { Terminal::AppleTerminal }
}

/// Opens `terminal` in the conversation's directory and runs its agent's resume command. Fails
/// before opening anything when the directory or the command is gone, so the UI can say which.
pub fn resume(
    adapters: &[SourceAdapter],
    reader: &Reader,
    host: &HostEnv,
    agent: &str,
    session_id: &str,
    terminal: Terminal,
) -> Result<(), ResumeError> {
    let unknown =
        || ResumeError::UnknownSession { agent: agent.to_owned(), session_id: session_id.to_owned() };
    let session = reader.session(agent, session_id)?.ok_or_else(unknown)?;
    let (adapter, command_for) = adapters
        .iter()
        .find(|adapter| adapter.id.as_str() == agent)
        .and_then(|adapter| Some((adapter, adapter.resume?)))
        .ok_or(ResumeError::Cannot(ResumeFailure::Unsupported))?;
    let cwd = session.cwd.ok_or(ResumeError::Cannot(ResumeFailure::NoDirectory))?;
    if !Path::new(&cwd).is_dir() {
        return Err(ResumeError::Cannot(ResumeFailure::DirectoryMissing { cwd }));
    }
    let mut command = command_for(session_id);
    let Some(program) = find_command(host, &command.program).or_else(|| {
        let recipe = adapter.setup.chat.and_then(|launch| launch.cli_update);
        cli::find_installed(host, &cli::search_dirs(host), &adapter.setup.cli, recipe)?
            .into_os_string()
            .into_string()
            .ok()
    }) else {
        return Err(ResumeError::Cannot(ResumeFailure::CommandMissing { program: command.program }));
    };
    command.program = program;
    let directory = adapter.config_directory(host);
    let (program, args) = launcher(terminal, &cwd, &command, directory).map_err(ResumeError::Cannot)?;
    open_terminal(program, &args)
        .map_err(|reason| ResumeError::Cannot(ResumeFailure::TerminalFailed { reason }))
}

/// The line Command Prompt runs. The program is always quoted: with the quotes wt.exe may add
/// around the whole line, cmd then sees more than two and removes only the outer pair, whatever
/// the path holds. No quoting keeps cmd from expanding `%NAME%`, and a `"` inside a word ends its
/// quotes, so a word holding either (or a line break) cannot reach cmd as written; PowerShell
/// takes any word literally.
fn cmd_line(command: &ResumeCommand) -> Result<String, ResumeFailure> {
    let words = std::iter::once(&command.program).chain(&command.args);
    if let Some(word) = words.into_iter().find(|w| w.contains(['%', '"']) || w.chars().any(char::is_control))
    {
        return Err(ResumeFailure::CannotRunInCommandPrompt { word: word.clone() });
    }
    let args: Vec<String> = command.args.iter().map(|arg| cmd_word(arg)).collect();
    Ok(format!("\"{}\" {}", command.program, args.join(" ")).trim_end().to_owned())
}

fn open_terminal(program: &str, args: &[String]) -> Result<(), String> {
    let output = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|err| format!("{program}: {err}"))?;
    if output.status.success() {
        return Ok(());
    }
    let said = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    Err(if said.is_empty() { format!("{program} exited with {}", output.status) } else { said })
}

/// What the terminal should run for `program`, or `None` when the user's shell does not find it.
/// Apps started from the Dock or Finder do not get the PATH the user's shell sets up, so macOS asks
/// a login shell and leaves resolving the name, aliases included, to the terminal's shell. Windows
/// apps inherit the user's PATH, and the file found there is what runs: PowerShell would otherwise
/// prefer an npm `.ps1` shim, which its default execution policy refuses.
fn find_command(host: &HostEnv, program: &str) -> Option<String> {
    if cfg!(windows) {
        let found = on_path(
            program,
            host.var("PATH").unwrap_or_default(),
            host.var("PATHEXT").unwrap_or(".COM;.EXE;.BAT;.CMD"),
        )?;
        return Some(found.into_os_string().into_string().unwrap_or_else(|_| program.to_owned()));
    }
    command_found(host, program).then(|| program.to_owned())
}

/// Whether a login shell finds `program`; `true` when it cannot say in time.
fn command_found(host: &HostEnv, program: &str) -> bool {
    let shell = host.var("SHELL").unwrap_or("/bin/sh");
    let probe = Command::new(shell)
        .args(["-lic", &format!("command -v {}", command_word(program))])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    let Ok(mut probe) = probe else { return true };
    let asked = Instant::now();
    while asked.elapsed() < SHELL_ANSWER {
        match probe.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(_) => return true,
        }
    }
    let _ = probe.kill();
    let _ = probe.wait();
    true
}

/// The first file in a `path` directory that Windows runs for `program`: the name with one of the
/// `pathext` extensions, or as it is when it already ends with one. A file without an executable
/// extension, such as npm's shell-script shim, is not run (Windows separates both lists with `;`).
fn on_path(program: &str, path: &str, pathext: &str) -> Option<PathBuf> {
    let extensions: Vec<String> =
        pathext.split(';').filter(|ext| !ext.is_empty()).map(str::to_lowercase).collect();
    let lower = program.to_lowercase();
    let names: Vec<String> = if extensions.iter().any(|ext| lower.ends_with(ext.as_str())) {
        vec![program.to_owned()]
    } else {
        extensions.iter().map(|ext| format!("{program}{ext}")).collect()
    };
    path.split(';')
        .filter(|dir| !dir.is_empty())
        .flat_map(|dir| names.iter().map(move |name| Path::new(dir).join(name)))
        .find(|file| file.is_file())
}

/// `program` as the command word of a shell line. A plain name stays bare: quoting it would stop
/// the shell from expanding the user's alias of that name, which `command -v` does accept.
fn command_word(program: &str) -> String {
    let plain = !program.is_empty()
        && !program.starts_with('-')
        && program.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '/'));
    if plain { program.to_owned() } else { posix_quoted(program) }
}

/// `word` as one word for a POSIX shell.
fn posix_quoted(word: &str) -> String {
    format!("'{}'", word.replace('\'', r"'\''"))
}

/// `word` as a PowerShell string literal, which expands nothing inside it. PowerShell also ends
/// such a literal at the typographic single quotes, so each of those is doubled like `'`.
fn powershell_quoted(word: &str) -> String {
    let mut quoted = String::with_capacity(word.len() + 2);
    quoted.push('\'');
    for c in word.chars() {
        if matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}') {
            quoted.push(c);
        }
        quoted.push(c);
    }
    quoted.push('\'');
    quoted
}

/// `word` for cmd, in `"` when it holds a space or a character cmd treats specially; `cmd_line`
/// has refused the characters quotes do not protect.
fn cmd_word(word: &str) -> String {
    let plain = !word.is_empty() && !word.chars().any(|c| c.is_whitespace() || "&|<>^()!,;=".contains(c));
    if plain { word.to_owned() } else { format!("\"{word}\"") }
}

/// `text` as an AppleScript string literal.
fn apple_script_quoted(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', r"\\").replace('"', "\\\""))
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::io;

    use catch_domain::{AgentId, Event, ParsedRecord};
    use catch_source::{DiscoveredFile, Discovery, RecordStream, SourceParser, SourceReader, open_appended};
    use catch_store::Writer;

    use super::*;
    use crate::Engine;

    fn claude(session: &str) -> ResumeCommand {
        ResumeCommand { program: "claude".into(), args: vec!["--resume".into(), session.into()] }
    }

    #[test]
    fn macos_terminals_run_the_resume_command_in_the_conversation_directory() {
        let (program, args) =
            launcher(Terminal::AppleTerminal, r#"/w/Bob's "app""#, &claude("s1"), None).expect("a launcher");
        assert_eq!(program, "osascript");
        assert_eq!(
            args,
            [
                "-e",
                r#"tell application "Terminal""#,
                "-e",
                "activate",
                "-e",
                r#"do script "cd '/w/Bob'\\''s \"app\"' && claude '--resume' 's1'""#,
                "-e",
                "end tell"
            ]
        );
        let (_, iterm) = launcher(Terminal::Iterm2, "/w/app", &claude("s1"), None).expect("a launcher");
        assert!(
            iterm.contains(
                &r#"tell current session of newWindow to write text "cd '/w/app' && claude '--resume' 's1'""#
                    .to_owned()
            )
        );
    }

    #[test]
    fn a_plain_program_name_stays_bare_so_the_users_alias_applies() {
        assert_eq!(command_word("claude"), "claude");
        assert_eq!(command_word("/opt/bin/claude-2.1"), "/opt/bin/claude-2.1");
        assert_eq!(command_word("my agent"), "'my agent'");
        assert_eq!(command_word("-x"), "'-x'");
        assert_eq!(command_word("a;rm"), "'a;rm'");
    }

    #[test]
    fn windows_terminal_starts_in_the_directory_with_the_chosen_shell() {
        let found = ResumeCommand {
            program: r"C:\Users\Jo O'Neil\AppData\Roaming\npm\claude.cmd".into(),
            args: vec!["--resume".into(), "s1".into()],
        };
        let (program, args) =
            launcher(Terminal::WindowsTerminalPowershell, r"C:\w\my app", &found, None).expect("a launcher");
        assert_eq!(program, "wt.exe");
        assert_eq!(
            args,
            [
                "-d",
                r"C:\w\my app",
                "powershell.exe",
                "-NoExit",
                "-Command",
                r"& 'C:\Users\Jo O''Neil\AppData\Roaming\npm\claude.cmd' '--resume' 's1'"
            ]
        );
        let (_, cmd) = launcher(Terminal::WindowsTerminalCmd, r"C:\w", &found, None).expect("a launcher");
        assert_eq!(
            cmd,
            [
                "-d",
                r"C:\w",
                "cmd.exe",
                "/v:off",
                "/k",
                r#""C:\Users\Jo O'Neil\AppData\Roaming\npm\claude.cmd" --resume s1"#
            ]
        );
    }

    #[test]
    fn powershell_keeps_typographic_quotes_inside_the_literal() {
        let found = ResumeCommand {
            program: "C:\\Users\\Jo O\u{2019}Neil\\claude.cmd".into(),
            args: vec!["\u{2018}s\u{201A}1\u{201B}".into()],
        };
        let (_, args) =
            launcher(Terminal::WindowsTerminalPowershell, r"C:\w", &found, None).expect("a launcher");
        assert_eq!(
            args[5],
            "& 'C:\\Users\\Jo O\u{2019}\u{2019}Neil\\claude.cmd' '\u{2018}\u{2018}s\u{201A}\u{201A}1\u{201B}\u{201B}'"
        );
    }

    #[test]
    fn windows_terminal_receives_semicolons_escaped() {
        let (_, args) =
            launcher(Terminal::WindowsTerminalCmd, r"C:\work\a;b", &claude("s1"), None).expect("a launcher");
        assert_eq!(args, ["-d", r"C:\work\a\;b", "cmd.exe", "/v:off", "/k", r#""claude" --resume s1"#]);
        let (_, args) =
            launcher(Terminal::WindowsTerminalPowershell, r"C:\w", &claude("s;1"), None).expect("a launcher");
        assert_eq!(args[5], r"& 'claude' '--resume' 's\;1'");
    }

    #[test]
    fn command_prompt_refuses_what_it_would_expand_and_powershell_takes_it() {
        let percent = ResumeCommand { program: r"C:\Tools\%OS%\claude.exe".into(), args: Vec::new() };
        let quote = claude(r#"s1" & calc & ""#);
        for command in [&percent, &quote, &claude("s1\r\ncalc")] {
            let refused = launcher(Terminal::WindowsTerminalCmd, r"C:\w", command, None);
            assert!(matches!(refused, Err(ResumeFailure::CannotRunInCommandPrompt { .. })), "{refused:?}");
        }
        let (_, args) =
            launcher(Terminal::WindowsTerminalPowershell, r"C:\w", &percent, None).expect("a launcher");
        assert_eq!(args[5], r"& 'C:\Tools\%OS%\claude.exe'");
    }

    #[test]
    fn the_file_windows_runs_is_found_on_path() {
        let empty = tempfile::tempdir().expect("a temporary directory");
        let npm = tempfile::tempdir().expect("a temporary directory");
        // What npm installs for one command: a shell script, a PowerShell script and a batch file.
        for shim in ["claude", "claude.ps1", "claude.cmd"] {
            fs::write(npm.path().join(shim), "").expect("a fake program");
        }
        let path = format!("{};;{}", empty.path().display(), npm.path().display());
        let pathext = ".COM;.EXE;.BAT;.CMD";
        assert_eq!(on_path("claude", &path, pathext), Some(npm.path().join("claude.cmd")));
        assert_eq!(on_path("claude.cmd", &path, pathext), Some(npm.path().join("claude.cmd")));
        assert_eq!(on_path("codex", &path, pathext), None);
    }

    /// One conversation `s1` that ran in `cwd`, as a minimal adapter reports it.
    struct OneSession {
        file: std::path::PathBuf,
        cwd: String,
    }

    impl SourceReader for OneSession {
        fn discover(&self) -> Discovery {
            Discovery {
                files: vec![DiscoveredFile {
                    size: None,
                    path: self.file.clone(),
                    role: catch_domain::FileRole::Main,
                    modified: None,
                    archived: false,
                }],
                failures: Vec::new(),
            }
        }

        fn open(
            &self,
            file: &DiscoveredFile,
            cursor: Option<&catch_domain::Cursor>,
        ) -> io::Result<Option<Box<dyn RecordStream + '_>>> {
            open_appended(&file.path, cursor, str::to_owned)
        }

        fn strip_version(&self) -> u32 {
            1
        }

        fn watch_roots(&self) -> Vec<std::path::PathBuf> {
            Vec::new()
        }
    }

    impl SourceParser for OneSession {
        fn parse_version(&self) -> u32 {
            1
        }

        fn parse(&self, _: &str) -> ParsedRecord {
            ParsedRecord {
                session_id: Some("s1".into()),
                cwd: Some(self.cwd.clone()),
                events: vec![Event::Prompt { text: "hi".into() }],
                ..Default::default()
            }
        }
    }

    /// Check cleanup rather than relying on TempDir's Drop, which ignores Windows errors.
    struct TestStoreDir(Option<tempfile::TempDir>);

    impl Drop for TestStoreDir {
        fn drop(&mut self) {
            let dir = self.0.take().unwrap();
            // The owner must have released its writer before the directory reaches Drop.
            drop(Writer::open(&dir.path().join("data")).expect("test engine closes before its TempDir"));
            dir.close().expect("all test database handles close before directory cleanup");
        }
    }

    /// An engine that indexed conversation `s1` of `agent`, and the adapters a caller holds.
    fn indexed(
        cwd: &str,
        resume: Option<fn(&str) -> ResumeCommand>,
    ) -> (Engine, Vec<SourceAdapter>, TestStoreDir) {
        let dir = tempfile::tempdir().expect("a temporary directory");
        let file = dir.path().join("s1.jsonl");
        fs::write(&file, "{}\n").expect("a session file");
        let adapter = || {
            let source = || Box::new(OneSession { file: file.clone(), cwd: cwd.to_owned() });
            SourceAdapter {
                id: AgentId("agent".into()),
                name: "Agent".into(),
                reader: source(),
                parser: source(),
                resume,
                setup: crate::test_support::SETUP,
            }
        };
        let writer = Writer::open(&dir.path().join("data")).expect("the store opens");
        let mut engine = Engine::new(writer, vec![adapter()], HostEnv::default());
        engine.sync().expect("the sync runs");
        // Tuple fields drop in declaration order: close every database before deleting its directory.
        (engine, vec![adapter()], TestStoreDir(Some(dir)))
    }

    fn failure(result: Result<(), ResumeError>) -> ResumeFailure {
        match result {
            Err(ResumeError::Cannot(failure)) => failure,
            other => panic!("expected a failure the user can act on, got {other:?}"),
        }
    }

    #[test]
    fn a_conversation_that_cannot_be_reopened_says_why_before_opening_anything() {
        let host = HostEnv::default();
        let resume_in = |(engine, adapters, _): &(Engine, Vec<SourceAdapter>, TestStoreDir),
                         session: &str| {
            resume(adapters, engine.reader(), &host, "agent", session, Terminal::AppleTerminal)
        };
        let moved = indexed("/no/such/directory", Some(claude));
        assert_eq!(
            failure(resume_in(&moved, "s1")),
            ResumeFailure::DirectoryMissing { cwd: "/no/such/directory".into() }
        );

        let unsupported = indexed("/", None);
        assert_eq!(failure(resume_in(&unsupported, "s1")), ResumeFailure::Unsupported);

        let missing =
            |_: &str| ResumeCommand { program: "catch-test-no-such-program".into(), args: Vec::new() };
        let not_installed = indexed(&std::env::temp_dir().to_string_lossy(), Some(missing));
        assert_eq!(
            failure(resume_in(&not_installed, "s1")),
            ResumeFailure::CommandMissing { program: "catch-test-no-such-program".into() }
        );

        assert!(matches!(resume_in(&not_installed, "s2"), Err(ResumeError::UnknownSession { .. })));
    }
}
