use catch_domain::{ResumeFailure, Terminal};
use catch_source::ResumeCommand;

use super::{apple_script_quoted, cmd_line, command_word, posix_quoted, powershell_quoted};

/// The program that opens `terminal` in `cwd` running `command`, and its arguments, or why that
/// terminal cannot be given `command` as written.
pub(super) fn launcher(
    terminal: Terminal,
    cwd: &str,
    command: &ResumeCommand,
    directory: Option<(&str, &str)>,
) -> Result<(&'static str, Vec<String>), ResumeFailure> {
    let line = || {
        let args: Vec<String> = command.args.iter().map(|arg| posix_quoted(arg)).collect();
        let source = directory
            .map_or_else(String::new, |(key, path)| format!("export {key}={} && ", posix_quoted(path)));
        format!("cd {} && {source}{} {}", posix_quoted(cwd), command_word(&command.program), args.join(" "))
    };
    // Both macOS terminals run the line in an interactive login shell, so the user's PATH holds.
    let apple_script = |lines: &[String]| -> (&'static str, Vec<String>) {
        ("osascript", lines.iter().flat_map(|line| ["-e".to_owned(), line.clone()]).collect())
    };
    // wt.exe joins the words after the shell into one command line, wrapping a word that holds a
    // space in `"` without escaping anything inside; so each shell gets its line as one word that
    // quotes with what that shell understands.
    let windows_terminal = |shell: &[&str], line: String| -> (&'static str, Vec<String>) {
        let mut args = vec!["-d".to_owned(), cwd.to_owned()];
        args.extend(shell.iter().map(|&word| word.to_owned()));
        args.push(line);
        // wt.exe splits every argument at `;` into separate commands, option values included; `\;`
        // reaches the shell as a literal `;`.
        ("wt.exe", args.into_iter().map(|arg| arg.replace(';', r"\;")).collect())
    };
    Ok(match terminal {
        Terminal::AppleTerminal => apple_script(&[
            r#"tell application "Terminal""#.to_owned(),
            "activate".to_owned(),
            format!("do script {}", apple_script_quoted(&line())),
            "end tell".to_owned(),
        ]),
        Terminal::Iterm2 => apple_script(&[
            r#"tell application "iTerm""#.to_owned(),
            "activate".to_owned(),
            "set newWindow to (create window with default profile)".to_owned(),
            format!("tell current session of newWindow to write text {}", apple_script_quoted(&line())),
            "end tell".to_owned(),
        ]),
        Terminal::WindowsTerminalPowershell => {
            let words: Vec<String> = std::iter::once(&command.program)
                .chain(&command.args)
                .map(|w| powershell_quoted(w))
                .collect();
            let source = directory.map_or_else(String::new, |(key, path)| {
                format!("$env:{key} = {}; ", powershell_quoted(path))
            });
            windows_terminal(
                &["powershell.exe", "-NoExit", "-Command"],
                format!("{source}& {}", words.join(" ")),
            )
        }
        // `/v:off` keeps `!` literal whatever the user's registry sets for delayed expansion.
        Terminal::WindowsTerminalCmd => {
            let source = match directory {
                Some((_, path)) if path.contains(['%', '"']) || path.chars().any(char::is_control) => {
                    return Err(ResumeFailure::CannotRunInCommandPrompt { word: path.into() });
                }
                Some((key, path)) => format!("set \"{key}={path}\" && "),
                None => String::new(),
            };
            windows_terminal(&["cmd.exe", "/v:off", "/k"], format!("{source}{}", cmd_line(command)?))
        }
    })
}
