//! The WebView's content process can end under the page: WKWebView kills it under memory pressure,
//! and a WebView2 renderer can crash. The window then goes blank and no React error boundary runs,
//! so the shell reloads the page. A page that keeps ending would reload forever, so after three
//! automatic reloads within a minute the shell asks the user instead, once, until they answer.
//!
//! The page words that question in the UI's language ahead of time, because once it is needed the
//! page cannot run; the shell shows the words it sent last.
//!
//! The hooks exist only on macOS and Windows. Linux compiles the rest for the bindings, the command
//! the page calls and the tests.

// Only macOS and Windows reload the page or show the dialog; Linux never reads the budget or the words.
#![cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]

use std::collections::VecDeque;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde::Deserialize;

const RELOADS: usize = 3;
const PERIOD: Duration = Duration::from_secs(60);

/// The shell's automatic reloads within the last [`PERIOD`], oldest first, and whether it is
/// asking the user.
#[derive(Default)]
pub struct Reloads(Mutex<Budget>);

#[derive(Default)]
struct Budget {
    recent: VecDeque<Instant>,
    asking: bool,
}

/// What the shell does when the page's content process ends.
#[derive(Debug, PartialEq, Eq)]
enum Next {
    Reload,
    Ask,
    /// The user has not answered yet; another question would only stack on top of it.
    Wait,
}

impl Reloads {
    /// Spends one automatic reload, or asks once this minute's reloads are spent.
    fn next(&self, now: Instant) -> Next {
        let mut budget = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if budget.asking {
            return Next::Wait;
        }
        while budget.recent.front().is_some_and(|at| now.duration_since(*at) >= PERIOD) {
            budget.recent.pop_front();
        }
        if budget.recent.len() >= RELOADS {
            budget.asking = true;
            return Next::Ask;
        }
        budget.recent.push_back(now);
        Next::Reload
    }

    /// The user chose to reload, so the next endings are reloaded automatically again.
    fn clear(&self) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = Budget::default();
    }
}

/// What the recovery dialog says, in the UI's language. The page sends it as it starts and whenever
/// the language changes; until a page has, the dialog is in English.
#[derive(Clone, Deserialize, specta::Type)]
pub struct RecoveryText {
    title: String,
    message: String,
    reload: String,
    quit: String,
}

impl Default for RecoveryText {
    fn default() -> Self {
        Self {
            title: "Catch's page stopped unexpectedly several times".into(),
            message: "Reload the page to try again. If this keeps happening, quit and reopen Catch.".into(),
            reload: "Reload".into(),
            quit: "Quit Catch".into(),
        }
    }
}

/// The [`RecoveryText`] the page sent last.
#[derive(Default)]
pub struct DialogText(Mutex<RecoveryText>);

impl DialogText {
    fn latest(&self) -> RecoveryText {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }
}

/// Keeps the words the page sent for the recovery dialog, which shows when the page cannot.
#[tauri::command]
#[specta::specta]
#[expect(clippy::needless_pass_by_value, reason = "Tauri hands managed state to commands by value")]
pub fn set_recovery_text(text: RecoveryText, dialog: tauri::State<'_, DialogText>) {
    *dialog.0.lock().unwrap_or_else(PoisonError::into_inner) = text;
}

#[cfg(target_os = "macos")]
pub use hooks::content_process_ended;
#[cfg(windows)]
pub use hooks::watch_webview2;

#[cfg(any(target_os = "macos", windows))]
mod hooks {
    use std::time::Instant;

    use catch_engine::runtime_log::{Event, record};
    use tauri::{Manager, Webview};
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

    use super::{DialogText, Next, Reloads};

    /// On macOS Tauri calls this instead of its own reload, which has no limit.
    pub fn content_process_ended(webview: &Webview) {
        record(Event::UiProcessEnded);
        match webview.state::<Reloads>().next(Instant::now()) {
            Next::Reload => reload(webview),
            Next::Ask => ask(webview.clone()),
            Next::Wait => {}
        }
    }

    /// The page cannot show anything now, so a native dialog offers the two ways on. It belongs to
    /// Catch's window: a sheet on macOS and an owned dialog on Windows. Without a parent, macOS
    /// shows a system alert from another process, which can stay out of sight of the blank window.
    fn ask(webview: Webview) {
        let text = webview.state::<DialogText>().latest();
        webview
            .dialog()
            .message(text.message)
            .title(text.title)
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(text.reload, text.quit))
            .parent(&webview.window())
            .show(move |chose_reload| {
                // Quitting stops conversations and sync first, as the close button does, and may
                // ask about running conversations or report a stop it could not confirm. The page
                // shows those, so it is reloaded either way.
                if !chose_reload {
                    crate::quit::request_from_recovery(webview.app_handle());
                }
                webview.state::<Reloads>().clear();
                reload(&webview);
            });
    }

    /// Reloads the page, whose content process ended, so a quit question it showed waits for the
    /// reloaded page to read it.
    fn reload(webview: &Webview) {
        crate::quit::reloading_page(webview.app_handle());
        // Reloading fails only once the event loop has stopped, when Catch is quitting.
        let _ = webview.reload();
    }

    /// Tauri has no hook for WebView2's `ProcessFailed`, so the shell registers one on the
    /// controller. Only an exited main-frame renderer is recovered: WebView2 starts a new one on
    /// an error page, and reloading brings the page back.
    #[cfg(windows)]
    #[allow(unsafe_code)]
    pub fn watch_webview2(webview: &Webview) {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        };
        use webview2_com::ProcessFailedEventHandler;

        let page = webview.clone();
        // Fails only once the event loop has stopped; there is no page left to recover then.
        let _ = webview.with_webview(move |platform| {
            let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                // SAFETY: `args` is the event argument WebView2 passes to this call, alive for its
                // duration, and `kind` is a valid place for the value it writes.
                unsafe { args.ProcessFailedKind(&mut kind)? };
                if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                    content_process_ended(&page);
                }
                Ok(())
            }));
            let mut token = 0_i64;
            // SAFETY: Tauri runs this on the thread that owns the controller and passes the live
            // controller; WebView2 keeps its own reference to the handler while it is registered.
            // Without the handler the page still works; only a renderer crash stays unrecovered.
            let _ = unsafe {
                platform
                    .controller()
                    .CoreWebView2()
                    .and_then(|core| core.add_ProcessFailed(&handler, &mut token))
            };
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_reloads_three_times_a_minute_and_then_the_user_decides_once() {
        let reloads = Reloads::default();
        let start = Instant::now();
        let at = |seconds| reloads.next(start + Duration::from_secs(seconds));
        assert_eq!([at(0), at(1), at(2)], [Next::Reload, Next::Reload, Next::Reload]);
        assert_eq!(at(60), Next::Reload, "the first reload is a minute old");
        assert_eq!(at(60), Next::Ask, "a fourth ending within a minute asks the user");
        assert_eq!(at(61), Next::Wait, "an ending while the user decides adds no second question");
        assert_eq!(at(200), Next::Wait, "the question stays open until the user answers");
        reloads.clear();
        assert_eq!([at(201), at(201), at(201)], [Next::Reload, Next::Reload, Next::Reload]);
        assert_eq!(at(201), Next::Ask, "the user's reload starts a full budget, not a larger one");
    }
}
