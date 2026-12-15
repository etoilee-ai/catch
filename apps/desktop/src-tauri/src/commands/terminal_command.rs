//! The channel's command on `PATH` (ADR-0015 §3): what settings show of it, and adding or removing
//! it when the user asks. The engine decides what is Catch's; each platform puts it its own way.

use catch_domain::TerminalCommand;
use catch_engine::terminal_command::{self, Placement};
use tauri::State;

use super::skills::AppCli;
use super::{CommandError, blocking};
use crate::sync::Shared;

#[tauri::command]
#[specta::specta]
pub async fn terminal_command(
    shared: State<'_, Shared>,
    cli: State<'_, AppCli>,
) -> Result<TerminalCommand, CommandError> {
    let place = placement(&shared, &cli);
    let command = cli.command();
    blocking(move || Ok::<_, CommandError>(terminal_command::overview(&place, command))).await
}

/// Adds the command, or repairs Catch's link after the app moved; on macOS this may ask for an
/// administrator, and closing that request changes nothing.
#[tauri::command]
#[specta::specta]
pub async fn add_terminal_command(
    shared: State<'_, Shared>,
    cli: State<'_, AppCli>,
) -> Result<(), CommandError> {
    let place = placement(&shared, &cli);
    blocking(move || terminal_command::add(&place)).await
}

#[tauri::command]
#[specta::specta]
pub async fn remove_terminal_command(
    shared: State<'_, Shared>,
    cli: State<'_, AppCli>,
) -> Result<(), CommandError> {
    let place = placement(&shared, &cli);
    blocking(move || terminal_command::remove(&place)).await
}

/// Shows where the command goes selected in Finder or File Explorer, such as something else of its
/// name that Catch does not replace; it is never opened.
#[tauri::command]
#[specta::specta]
pub async fn reveal_terminal_command(
    shared: State<'_, Shared>,
    cli: State<'_, AppCli>,
) -> Result<(), CommandError> {
    let place = placement(&shared, &cli);
    blocking(move || Ok::<_, CommandError>(terminal_command::reveal(&place)?)).await
}

#[cfg(target_os = "macos")]
fn placement(shared: &Shared, cli: &AppCli) -> impl Placement + Send + 'static {
    terminal_command::Links::system(cli.command(), cli.path(), &shared.data_dir)
}

#[cfg(windows)]
fn placement(shared: &Shared, cli: &AppCli) -> impl Placement + Send + 'static {
    terminal_command::UserPath::system(cli.path(), catch_domain::BuildChannel::current(), &shared.host)
}

/// Linux runs the desktop only for development: the link goes in `/usr/local/bin` as on macOS, but
/// nothing asks for an administrator, so it is made only where the user can write.
#[cfg(not(any(target_os = "macos", windows)))]
fn placement(shared: &Shared, cli: &AppCli) -> impl Placement + Send + 'static {
    use std::path::Path;
    terminal_command::Links::new(
        cli.command(),
        cli.path(),
        Path::new("/usr/local/bin"),
        &shared.data_dir,
        NoAdministrator,
    )
}

#[cfg(not(any(target_os = "macos", windows)))]
struct NoAdministrator;

#[cfg(not(any(target_os = "macos", windows)))]
impl terminal_command::Administrator for NoAdministrator {
    fn make(
        &self,
        change: terminal_command::Change<'_>,
    ) -> Result<terminal_command::Granted, terminal_command::TerminalCommandError> {
        use terminal_command::Change;
        let (Change::Link { link, .. } | Change::Relink { link, .. } | Change::Unlink { link }) = change;
        let denied = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        Err(terminal_command::TerminalCommandError::Failed {
            path: link.display().to_string(),
            detail: catch_domain::SystemText::of(&denied),
        })
    }
}
