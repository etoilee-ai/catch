//! What a browser test or a design screen asks of one method before the engine answers it: hold
//! it until released, answer it late, or fail it with a given error, so the UI's waits and failures
//! show on the real engine (ADR-0013). `POST /control` sets one; the same request with the method
//! alone clears it, and `/reset` clears them all. A call a reset ends fails instead of reaching the
//! store the reset puts back, so an edit a test left held cannot change the next test's data.

use std::collections::HashMap;
use std::sync::{Condvar, Mutex, PoisonError};
use std::time::Duration;

use serde::Deserialize;
use serde_json::Value;

/// The longest a control may hold or delay a call, so a test that forgets one cannot hang a
/// connection forever.
const LONGEST: Duration = Duration::from_secs(120);

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Request {
    method: String,
    #[serde(default)]
    hold: bool,
    delay_ms: Option<u64>,
    /// The `CommandError` the method answers with.
    error: Option<Value>,
}

#[derive(Clone)]
enum Control {
    Hold,
    Delay(Duration),
    Fail(Value),
}

#[derive(Default)]
pub struct Controls {
    state: Mutex<State>,
    changed: Condvar,
}

#[derive(Default)]
struct State {
    methods: HashMap<String, Control>,
    /// How many resets cleared the controls, so a waiting call knows one came.
    resets: u64,
    /// Calls waiting on a control now.
    waiting: usize,
}

impl Controls {
    pub fn set(&self, request: Request) -> Result<(), &'static str> {
        let control = match (request.hold, request.delay_ms, request.error) {
            (false, None, None) => None,
            (true, None, None) => Some(Control::Hold),
            (false, Some(ms), None) => Some(Control::Delay(Duration::from_millis(ms).min(LONGEST))),
            (false, None, Some(error)) => Some(Control::Fail(error)),
            _ => return Err("set one of hold, delayMs and error"),
        };
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        match control {
            Some(control) => state.methods.insert(request.method, control),
            None => state.methods.remove(&request.method),
        };
        self.changed.notify_all();
        Ok(())
    }

    pub fn clear(&self) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.methods.clear();
        state.resets += 1;
        self.changed.notify_all();
    }

    /// Waits as the control on `method` says; the error to answer with when it fails. Clearing
    /// the control ends a hold or a delay at once and the call goes on; a reset ends it with an
    /// error, as the store the call was made for is gone, and asking again will not bring it back.
    pub fn before(&self, method: &str) -> Option<Value> {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        let (wait, mut waiting): (Duration, fn(&Control) -> bool) = match state.methods.get(method)? {
            Control::Hold => (LONGEST, |control| matches!(control, Control::Hold)),
            Control::Delay(delay) => (*delay, |control| matches!(control, Control::Delay(_))),
            Control::Fail(error) => return Some(error.clone()),
        };
        let resets = state.resets;
        state.waiting += 1;
        let (mut state, _) = self
            .changed
            .wait_timeout_while(state, wait, |state| {
                state.resets == resets && state.methods.get(method).is_some_and(&mut waiting)
            })
            .unwrap_or_else(PoisonError::into_inner);
        state.waiting -= 1;
        if state.resets != resets {
            return Some(serde_json::json!({
                "kind": "failed", "message": "catch-dev-server was reset", "retryable": false
            }));
        }
        match state.methods.get(method) {
            Some(Control::Fail(error)) => Some(error.clone()),
            _ => None,
        }
    }

    /// Calls waiting on a control now.
    #[cfg(test)]
    fn waiting(&self) -> usize {
        self.state.lock().unwrap_or_else(PoisonError::into_inner).waiting
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::Instant;

    use serde_json::json;

    use super::*;

    fn set(controls: &Controls, request: Value) -> Result<(), &'static str> {
        controls.set(serde_json::from_value(request).unwrap())
    }

    #[test]
    fn a_held_method_answers_once_released_and_others_answer_at_once() {
        let controls = Arc::new(Controls::default());
        set(&controls, json!({ "method": "listProjects", "hold": true })).unwrap();
        assert_eq!(controls.before("listSessions"), None);
        let waiting = Arc::clone(&controls);
        let held = std::thread::spawn(move || waiting.before("listProjects"));
        std::thread::sleep(Duration::from_millis(50));
        assert!(!held.is_finished());
        set(&controls, json!({ "method": "listProjects" })).unwrap();
        assert_eq!(held.join().unwrap(), None);
    }

    #[test]
    fn a_reset_fails_what_was_held_and_failures_answer_their_error() {
        let controls = Arc::new(Controls::default());
        set(&controls, json!({ "method": "changeProject", "hold": true })).unwrap();
        set(&controls, json!({ "method": "setPromptCommon", "delayMs": 60_000 })).unwrap();
        let waiting = ["changeProject", "setPromptCommon"].map(|method| {
            let controls = Arc::clone(&controls);
            std::thread::spawn(move || controls.before(method))
        });
        while controls.waiting() < 2 {
            std::thread::yield_now();
        }
        controls.clear();
        for call in waiting {
            let error = call.join().unwrap().expect("a call a reset ended fails");
            assert_eq!(error["kind"], "failed");
        }
        assert_eq!(controls.before("changeProject"), None);

        let error = json!({ "kind": "store_busy" });
        set(&controls, json!({ "method": "listProjects", "error": error })).unwrap();
        assert_eq!(controls.before("listProjects"), Some(error));
        let start = Instant::now();
        set(&controls, json!({ "method": "listProjects", "delayMs": 30 })).unwrap();
        assert_eq!(controls.before("listProjects"), None);
        assert!(start.elapsed() >= Duration::from_millis(30));
        assert!(set(&controls, json!({ "method": "listProjects", "hold": true, "delayMs": 1 })).is_err());
    }
}
