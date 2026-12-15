//! Quitting Catch. The window's close button and the menu's Quit both come here first, so a turn
//! that is running or waiting for the user is not interrupted without the user saying so. Quitting
//! stops chat work and sync the way installing an update does (ADR-0006 "Update shutdown"), so the
//! agents Catch started exit with it.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use catch_chat::Chats;
use catch_domain::shutdown::ShutdownError;
use tauri::{AppHandle, Manager};
use tauri_specta::Event;

use crate::commands::{CommandError, blocking};
use crate::sync::Shared;

/// The menu item that replaces the platform's Quit, so ⌘Q asks like the close button does.
pub const MENU_ID: &str = "catch-quit";

/// How long stopping may take before Catch says it could not confirm that the agents exited.
const STOP_DEADLINE: Duration = Duration::from_secs(15);

/// How long the window has to show the question. A window that does not answer cannot ask, and
/// must not keep Catch from quitting.
const ANSWER_DEADLINE: Duration = Duration::from_secs(3);

/// Announces that quitting needs the user; `quit_status` says what to show.
#[derive(Debug, Clone, serde::Serialize, specta::Type, tauri_specta::Event)]
pub struct QuitRequested;

/// What the window shows about quitting.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum QuitStatus {
    /// Nothing to ask: no quit is pending, or the user chose to stay.
    Open,
    /// Quitting would interrupt `conversations` that run or wait for the user.
    Asking { conversations: u32 },
    /// Conversations and sync are stopping; Catch quits once they have.
    Stopping,
    /// Catch could not confirm that its agents exited; conversations and sync stay stopped.
    Failed { reason: ShutdownError },
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
enum Phase {
    #[default]
    Open,
    /// `question` tells this question from earlier ones the user answered; `shown` once the window
    /// read it.
    Asking {
        question: u64,
        shown: bool,
    },
    Stopping,
    Failed(ShutdownError),
}

/// What to do when the user asks to quit.
#[derive(Debug, PartialEq, Eq)]
enum Step {
    /// Ask first (again, when the question or a failure is already showing).
    Ask,
    /// Nothing would be interrupted: stop and quit.
    Stop,
    /// Already stopping; quitting follows.
    Wait,
}

/// Whether `question` is still waiting for a window that never read it. A question the user
/// answered and a later one both leave it settled, so its deadline never cuts another one short.
fn unread(phase: &Phase, question: u64) -> bool {
    *phase == Phase::Asking { question, shown: false }
}

fn step(phase: &Phase, conversations: usize) -> Step {
    match phase {
        Phase::Stopping => Step::Wait,
        Phase::Open if conversations == 0 => Step::Stop,
        Phase::Open | Phase::Asking { .. } | Phase::Failed(_) => Step::Ask,
    }
}

#[derive(Default)]
pub struct Quit {
    phase: Mutex<Phase>,
    questions: AtomicU64,
}

impl Quit {
    fn phase(&self) -> std::sync::MutexGuard<'_, Phase> {
        self.phase.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The user asked to quit, from the close button or the menu. The caller keeps the window open:
/// Catch exits once its work has stopped.
#[expect(clippy::disallowed_methods, reason = "stopping the core must leave the window event loop free")]
pub fn request(app: &AppHandle) {
    let conversations = app.state::<Arc<Chats>>().interrupted_by_quit();
    let quit = app.state::<Quit>();
    let mut phase = quit.phase();
    match step(&phase, conversations) {
        Step::Wait => {}
        Step::Stop => {
            *phase = Phase::Stopping;
            drop(phase);
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || stop_and_exit(&app));
        }
        Step::Ask => {
            if *phase == Phase::Open {
                let question = quit.questions.fetch_add(1, Ordering::Relaxed);
                *phase = Phase::Asking { question, shown: false };
                drop(phase);
                stop_unless_read(app.clone(), question);
            } else {
                drop(phase);
            }
            let _ = QuitRequested.emit(app);
        }
    }
}

/// The recovery dialog's 退出 Catch, offered when the page keeps ending. It quits as the close
/// button does, except after a stop Catch could not confirm: the page that offers 仍然退出 cannot
/// stay up to offer it, so choosing to quit here quits anyway.
#[cfg(any(target_os = "macos", windows))]
pub fn request_from_recovery(app: &AppHandle) {
    if matches!(*app.state::<Quit>().phase(), Phase::Failed(_)) {
        app.exit(0);
    } else {
        request(app);
    }
}

/// The page is being reloaded after its content process ended. A question the ended page showed
/// ended with it, and like a question no window read, it must not keep Catch from quitting: it gets
/// a new deadline for the reloaded page to read it. While the recovery dialog waits for the user,
/// nothing reloads, so no deadline runs under it.
#[cfg(any(target_os = "macos", windows))]
pub fn reloading_page(app: &AppHandle) {
    let quit = app.state::<Quit>();
    let question = quit.questions.fetch_add(1, Ordering::Relaxed);
    if unshow(&mut quit.phase(), question) {
        stop_unless_read(app.clone(), question);
    }
}

/// Makes a question the page showed `question`, unread again; false when no question was showing.
#[cfg(any(target_os = "macos", windows, test))]
fn unshow(phase: &mut Phase, question: u64) -> bool {
    if !matches!(phase, Phase::Asking { shown: true, .. }) {
        return false;
    }
    *phase = Phase::Asking { question, shown: false };
    true
}

/// Stops and exits once the answer deadline passes with `question` still unread.
#[expect(
    clippy::disallowed_methods,
    reason = "the quit deadline and shutdown run together on Tauri's blocking pool"
)]
fn stop_unless_read(app: AppHandle, question: u64) {
    // The deadline waits on Tauri's blocking pool: the shell starts no thread of its own.
    tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(ANSWER_DEADLINE);
        let quit = app.state::<Quit>();
        let mut phase = quit.phase();
        if unread(&phase, question) {
            *phase = Phase::Stopping;
            drop(phase);
            stop_and_exit(&app);
        }
    });
}

/// Stops conversations and sync, then exits; a failure is shown in the window instead. The window
/// shows the progress meanwhile: new work is already refused, and closing again changes nothing.
fn stop_and_exit(app: &AppHandle) {
    let _ = QuitRequested.emit(app);
    match stop(app) {
        Ok(()) => app.exit(0),
        Err(reason) => {
            *app.state::<Quit>().phase() = Phase::Failed(reason);
            let _ = QuitRequested.emit(app);
        }
    }
}

/// Closes admission for chat work and writer edits and waits for both, as an update does. Asking
/// again waits for the same work: a timeout never becomes success.
pub fn stop(app: &AppHandle) -> Result<(), ShutdownError> {
    let deadline = Instant::now() + STOP_DEADLINE;
    let writer = app.state::<Shared>().request_shutdown();
    let agents = app.state::<Arc<Chats>>().request_shutdown();
    writer.wait(deadline).and_then(|()| agents.wait(deadline))?;
    app.state::<Arc<catch_engine::background_archive::Manager>>().before_quit();
    Ok(())
}

/// Checks consent and closes chat admission together before stopping the writer. Asking leaves
/// both running; successful preparation preserves the same exit confirmation as quitting.
pub fn prepare_update(app: &AppHandle, allow_interrupt: bool) -> Result<Option<u32>, ShutdownError> {
    let deadline = Instant::now() + STOP_DEADLINE;
    let agents = match app.state::<Arc<Chats>>().request_update_shutdown(allow_interrupt) {
        Ok(agents) => agents,
        Err(count) => return Ok(Some(u32::try_from(count).unwrap_or(u32::MAX))),
    };
    let writer = app.state::<Shared>().request_shutdown();
    writer.wait(deadline).and_then(|()| agents.wait(deadline))?;
    Ok(None)
}

/// What the window shows about quitting. Reading the question counts as showing it.
#[tauri::command]
#[specta::specta]
#[expect(clippy::needless_pass_by_value, reason = "Tauri hands managed state to commands by value")]
pub fn quit_status(quit: tauri::State<'_, Quit>, chats: tauri::State<'_, Arc<Chats>>) -> QuitStatus {
    let mut phase = quit.phase();
    match &*phase {
        Phase::Open => QuitStatus::Open,
        &Phase::Asking { question, .. } => {
            *phase = Phase::Asking { question, shown: true };
            QuitStatus::Asking {
                conversations: u32::try_from(chats.interrupted_by_quit()).unwrap_or(u32::MAX),
            }
        }
        Phase::Stopping => QuitStatus::Stopping,
        &Phase::Failed(reason) => QuitStatus::Failed { reason },
    }
}

/// The user chose to quit, or to try stopping again after a failure. Returns only on failure:
/// on success Catch exits.
#[tauri::command]
#[specta::specta]
pub async fn confirm_quit(app: AppHandle) -> Result<(), CommandError> {
    {
        let quit = app.state::<Quit>();
        let mut phase = quit.phase();
        if !matches!(*phase, Phase::Asking { .. } | Phase::Failed(_)) {
            return Ok(());
        }
        *phase = Phase::Stopping;
    }
    blocking(move || match stop(&app) {
        Ok(()) => {
            app.exit(0);
            Ok(())
        }
        Err(reason) => {
            *app.state::<Quit>().phase() = Phase::Failed(reason);
            Err(CommandError::from(reason))
        }
    })
    .await
}

/// The user chose to stay. After a failure Catch cannot go back: its work is already stopped.
#[tauri::command]
#[specta::specta]
#[expect(clippy::needless_pass_by_value, reason = "Tauri hands managed state to commands by value")]
pub fn cancel_quit(quit: tauri::State<'_, Quit>) {
    let mut phase = quit.phase();
    if matches!(*phase, Phase::Asking { .. }) {
        *phase = Phase::Open;
    }
}

/// After a failure, the user chose to quit without the confirmation that the agents exited.
#[tauri::command]
#[specta::specta]
#[expect(clippy::needless_pass_by_value, reason = "Tauri hands managed state to commands by value")]
pub fn quit_anyway(app: AppHandle, quit: tauri::State<'_, Quit>) {
    if matches!(*quit.phase(), Phase::Failed(_)) {
        app.exit(0);
    }
}

/// The platform menu with Quit replaced by one that asks first. The platform's own Quit ends the
/// process before Catch hears of it.
#[cfg(target_os = "macos")]
pub fn menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind};

    let menu = Menu::default(app)?;
    if let Some(MenuItemKind::Submenu(application)) = menu.items()?.into_iter().next() {
        // The application menu ends with the platform's Quit.
        let items = application.items()?;
        if let Some(position) = items.iter().rposition(|item| matches!(item, MenuItemKind::Predefined(_))) {
            application.remove_at(position)?;
        }
        let name = &app.package_info().name;
        let quit = MenuItem::with_id(app, MENU_ID, format!("Quit {name}"), true, Some("CmdOrCtrl+Q"))?;
        application.append(&quit)?;
    }
    Ok(menu)
}

#[cfg(test)]
mod tests {
    use super::{Phase, ShutdownError, Step, step, unread, unshow};

    #[test]
    fn quitting_asks_only_when_it_would_interrupt_a_conversation() {
        assert_eq!(step(&Phase::Open, 0), Step::Stop);
        assert_eq!(step(&Phase::Open, 2), Step::Ask);
    }

    #[test]
    fn asking_again_shows_the_question_or_the_failure_and_stopping_is_never_restarted() {
        assert_eq!(step(&Phase::Asking { question: 0, shown: true }, 0), Step::Ask);
        assert_eq!(step(&Phase::Failed(ShutdownError::Unconfirmed), 0), Step::Ask);
        assert_eq!(step(&Phase::Stopping, 3), Step::Wait);
    }

    #[test]
    fn a_deadline_stops_only_its_own_question_while_no_window_read_it() {
        let asked = Phase::Asking { question: 1, shown: false };
        assert!(unread(&asked, 1));
        assert!(!unread(&asked, 0), "a question the user answered earlier cannot cut this one short");
        assert!(!unread(&Phase::Asking { question: 1, shown: true }, 1));
        assert!(!unread(&Phase::Open, 1));
    }

    #[test]
    fn a_question_the_ended_page_showed_waits_for_a_reader_again() {
        let mut shown = Phase::Asking { question: 1, shown: true };
        assert!(unshow(&mut shown, 2));
        assert!(unread(&shown, 2), "the reloaded page reads it, or its deadline quits");
        let mut waiting = Phase::Asking { question: 1, shown: false };
        assert!(!unshow(&mut waiting, 2), "an unread question keeps its own deadline");
        assert!(unread(&waiting, 1));
        for mut other in [Phase::Open, Phase::Stopping, Phase::Failed(ShutdownError::Unconfirmed)] {
            assert!(!unshow(&mut other, 2));
        }
    }
}
