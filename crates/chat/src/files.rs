//! File actions are restricted to paths observed in this conversation.
use super::{ChatError, Chats};
use catch_domain::shutdown::ShutdownError;
use catch_store::Reader;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

impl Chats {
    fn observed_file(
        &self,
        reader: &Reader,
        agent: &str,
        session_id: &str,
        runtime_id: Option<&str>,
        path: &str,
    ) -> Result<(PathBuf, PathBuf), ChatError> {
        let (cwd, paths) = if let Some(id) = runtime_id {
            let view = self.snapshot(id)?;
            if view.agent != agent || view.session_id.as_deref() != Some(session_id) {
                return Err(ChatError::Issue(catch_domain::ChatIssue::IdentityChanged));
            }
            (view.cwd, view.entries.into_iter().flat_map(|e| e.paths).collect::<Vec<_>>())
        } else {
            let session = reader
                .session(agent, session_id)?
                .ok_or(ChatError::History(catch_domain::HistoryIssue::ConversationRemoved))?;
            (
                session.cwd.ok_or(catch_domain::ChatIssue::RecordedDirectoryMissing)?,
                reader.files_written_in(agent, session_id)?,
            )
        };
        if !paths.iter().any(|p| p == path) {
            return Err(ChatError::Issue(catch_domain::ChatIssue::FileNotObserved));
        }
        let cwd = PathBuf::from(cwd);
        let file = if Path::new(path).is_absolute() { PathBuf::from(path) } else { cwd.join(path) };
        Ok((cwd, file))
    }

    /// The file `path` names, once this conversation observed it. The shell reveals it through the
    /// engine, which owns showing files in Finder or File Explorer.
    pub fn observed_path(
        &self,
        reader: &Reader,
        agent: &str,
        session_id: &str,
        runtime_id: Option<&str>,
        path: &str,
    ) -> Result<PathBuf, ChatError> {
        Ok(self.observed_file(reader, agent, session_id, runtime_id, path)?.1)
    }

    pub fn file_history(
        &self,
        reader: &Reader,
        agent: &str,
        session_id: &str,
        runtime_id: Option<&str>,
        path: &str,
    ) -> Result<String, ChatError> {
        let work = self.shutdown.admit()?;
        let result = self.file_history_inner(reader, agent, session_id, runtime_id, path);
        if !matches!(result, Err(ChatError::Shutdown(ShutdownError::Unconfirmed))) {
            work.confirm();
        }
        result
    }

    fn file_history_inner(
        &self,
        reader: &Reader,
        agent: &str,
        session_id: &str,
        runtime_id: Option<&str>,
        path: &str,
    ) -> Result<String, ChatError> {
        let (cwd, file) = self.observed_file(reader, agent, session_id, runtime_id, path)?;
        // Git builtins only; disable config mechanisms that could start programs during a read.
        let mut command = git_without_user_config();
        command
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_TERMINAL_PROMPT", "0")
            .args(["--no-pager", "-c", "core.fsmonitor=false", "-c", "core.hooksPath="])
            .arg("-C")
            .arg(cwd)
            .args([
                "log",
                "--no-ext-diff",
                "--no-textconv",
                "--no-show-signature",
                "--max-count=20",
                "--date=iso-strict",
                "--format=%h %ad %s",
                "--",
            ])
            .arg(file)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        bounded_output(command)
    }
}

/// Git that ignores the user's environment and global and system configuration, so only the
/// repository's own configuration applies.
pub(super) fn git_without_user_config() -> Command {
    let mut command = Command::new("git");
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("GIT_") {
            command.env_remove(key);
        }
    }
    let null = if cfg!(windows) { "NUL" } else { "/dev/null" };
    command.env("GIT_CONFIG_NOSYSTEM", "1").env("GIT_CONFIG_GLOBAL", null);
    command
}

fn bounded_output(mut command: Command) -> Result<String, ChatError> {
    let mut child = command.spawn().map_err(ChatError::GitIo)?;
    let out = child.stdout.take().expect("piped stdout");
    let err = child.stderr.take().expect("piped stderr");
    let (send, receive) = mpsc::channel();
    std::thread::spawn(move || {
        let mut text = String::new();
        let result = out.take(512 * 1024).read_to_string(&mut text);
        let _ = send.send((result, text));
    });
    let (errors, received_errors) = mpsc::channel();
    std::thread::spawn(move || {
        let mut text = String::new();
        let _ = err.take(16 * 1024).read_to_string(&mut text);
        let _ = errors.send(text);
    });
    let result = receive.recv_timeout(Duration::from_secs(5));
    // This is a read-only child: bound the lifetime even if a repository or Git stalls.
    let deadline = std::time::Instant::now() + Duration::from_secs(1);
    while !matches!(child.try_wait(), Ok(Some(_))) {
        if std::time::Instant::now() >= deadline {
            let _ = child.kill();
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let exit = child.wait().map_err(|_| ChatError::Shutdown(ShutdownError::Unconfirmed))?;
    let (read, text) = result.map_err(|_| ChatError::Issue(catch_domain::ChatIssue::GitTimeout))?;
    read?;
    if !exit.success() {
        return Err(match received_errors.recv_timeout(Duration::from_secs(1)) {
            Ok(detail) if !detail.is_empty() => ChatError::GitExited(detail),
            _ => catch_domain::ChatIssue::GitUnavailable.into(),
        });
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Git for building the fixture repository, unaffected by the developer's own configuration
    /// (commit signing, hooks, aliases), which would otherwise make the setup fail or differ.
    fn fixture_git(cwd: &Path) -> Command {
        let mut command = git_without_user_config();
        command.current_dir(cwd);
        command
    }

    #[test]
    fn git_history_is_scoped_and_an_unobserved_path_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().join("repo");
        std::fs::create_dir(&cwd).unwrap();
        let run = |args: &[&str]| {
            assert!(fixture_git(&cwd).args(args).output().unwrap().status.success());
        };
        run(&["init"]);
        std::fs::write(cwd.join("notes.txt"), "one").unwrap();
        run(&["add", "notes.txt"]);
        run(&[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "-m",
            "Recorded notes",
        ]);
        #[cfg(unix)]
        let verifier_marker = configure_signature_verifier(&cwd);
        let mut writer = catch_store::Writer::open(&dir.path().join("data")).unwrap();
        crate::test_support::add_records(
            &mut writer,
            "session",
            &[catch_domain::ParsedRecord {
                session_id: Some("session".into()),
                cwd: Some(cwd.to_string_lossy().into()),
                events: vec![catch_domain::Event::FileWritten {
                    path: "notes.txt".into(),
                    action: catch_domain::WriteAction::Created,
                }],
                ..Default::default()
            }],
        );
        let chats = Chats::new(catch_domain::HostEnv::default(), dir.path().into(), || {});
        assert!(
            chats
                .file_history(writer.reader(), "claude-code", "session", None, "notes.txt")
                .unwrap()
                .contains("Recorded notes")
        );
        #[cfg(unix)]
        assert!(!verifier_marker.exists(), "history must not run the repository's verifier");
        assert!(chats.file_history(writer.reader(), "claude-code", "session", None, "../private").is_err());
        std::fs::remove_file(cwd.join("notes.txt")).unwrap();
        assert!(
            chats
                .file_history(writer.reader(), "claude-code", "session", None, "notes.txt")
                .unwrap()
                .contains("Recorded notes")
        );
    }

    #[test]
    fn a_recorded_file_without_a_working_directory_reports_a_file_action_issue() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = catch_store::Writer::open(&dir.path().join("data")).unwrap();
        crate::test_support::add_records(
            &mut writer,
            "session",
            &[catch_domain::ParsedRecord {
                session_id: Some("session".into()),
                events: vec![catch_domain::Event::FileWritten {
                    path: "notes.txt".into(),
                    action: catch_domain::WriteAction::Created,
                }],
                ..Default::default()
            }],
        );
        let chats = Chats::new(catch_domain::HostEnv::default(), dir.path().into(), || {});
        assert!(matches!(
            chats.observed_path(writer.reader(), "claude-code", "session", None, "notes.txt"),
            Err(ChatError::Issue(catch_domain::ChatIssue::RecordedDirectoryMissing))
        ));
    }

    #[cfg(unix)]
    fn configure_signature_verifier(cwd: &Path) -> PathBuf {
        use std::io::Write;
        use std::os::unix::fs::PermissionsExt;
        let verifier = cwd.join("test-verifier");
        let marker = cwd.join("test-verifier.called");
        std::fs::write(&verifier, "#!/bin/sh\n: > \"$0.called\"\nexit 1\n").unwrap();
        std::fs::set_permissions(&verifier, std::fs::Permissions::from_mode(0o755)).unwrap();
        let git = |args: &[&str]| fixture_git(cwd).args(args).output().unwrap();
        let commit = git(&["cat-file", "commit", "HEAD"]);
        let signed = String::from_utf8(commit.stdout).unwrap().replacen(
            "\n\n",
            "\ngpgsig -----BEGIN PGP SIGNATURE-----\n test\n -----END PGP SIGNATURE-----\n\n",
            1,
        );
        let mut hash = fixture_git(cwd)
            .args(["hash-object", "-w", "-t", "commit", "--stdin"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        hash.stdin.take().unwrap().write_all(signed.as_bytes()).unwrap();
        let result = hash.wait_with_output().unwrap();
        assert!(result.status.success());
        let id = String::from_utf8(result.stdout).unwrap();
        assert!(git(&["update-ref", "HEAD", id.trim()]).status.success());
        assert!(git(&["config", "log.showSignature", "true"]).status.success());
        assert!(git(&["config", "gpg.program", verifier.to_str().unwrap()]).status.success());
        // Prove that this fixture really exercises the configured executable without the guard.
        git(&["log", "-1"]);
        assert!(marker.exists());
        std::fs::remove_file(&marker).unwrap();
        marker
    }
}
