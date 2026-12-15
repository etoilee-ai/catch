use std::process::{Command, Stdio};

/// Runs a command with inherited output; a non-zero exit is an error.
pub fn run(program: &str, args: &[&str]) -> Result<(), String> {
    let status = Command::new(program)
        .args(args)
        .status()
        .map_err(|err| format!("could not start `{program}`: {err}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("`{program} {}` exited with {status}", args.join(" ")))
    }
}

/// Runs a command and returns its standard output.
pub fn output(program: &str, args: &[&str]) -> Result<String, String> {
    let out = Command::new(program)
        .args(args)
        .stderr(Stdio::inherit())
        .output()
        .map_err(|err| format!("could not start `{program}`: {err}"))?;
    if !out.status.success() {
        return Err(format!("`{program} {}` exited with {}", args.join(" "), out.status));
    }
    String::from_utf8(out.stdout).map_err(|err| format!("`{program}` printed invalid UTF-8: {err}"))
}

pub fn require_cargo_tool(subcommand: &str, install: &str) -> Result<(), String> {
    let installed = Command::new("cargo")
        .args([subcommand, "--version"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success());
    if installed { Ok(()) } else { Err(format!("`cargo {subcommand}` is not installed; run `{install}`")) }
}

/// Files tracked by git or new and not ignored, relative to the repository root.
pub fn repo_files(root: &std::path::Path) -> Result<Vec<String>, String> {
    let root = root.to_str().ok_or("repository path is not UTF-8")?;
    let listing =
        output("git", &["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"])?;
    let mut files: Vec<String> =
        listing.split('\0').filter(|path| !path.is_empty()).map(str::to_owned).collect();
    files.sort();
    files.dedup();
    Ok(files)
}

/// The content of `path` at `git_ref`, or `None` when the file does not exist there.
pub fn file_at(root: &std::path::Path, git_ref: &str, path: &str) -> Result<Option<String>, String> {
    let root = root.to_str().ok_or("repository path is not UTF-8")?;
    let spec = format!("{git_ref}:{path}");
    let exists = Command::new("git")
        .args(["-C", root, "cat-file", "-e", &spec])
        .stderr(Stdio::null())
        .status()
        .map_err(|err| format!("could not start git: {err}"))?
        .success();
    if !exists {
        return Ok(None);
    }
    output("git", &["-C", root, "show", &spec]).map(Some)
}
