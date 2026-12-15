use std::collections::HashMap;
use std::sync::Arc;

use catch_domain::ChatPhase;
use catch_domain::shutdown::Shutdown;

use crate::{Chats, Slot, recover};

fn interrupted(slots: &HashMap<String, Slot>) -> usize {
    slots
        .values()
        .filter(|slot| {
            let state = slot.live.lock();
            state.view.phase == ChatPhase::Running
                || !state.pending.is_empty()
                || (state.view.phase == ChatPhase::Connecting
                    && (state.initial_prompt.is_some() || state.observing_foreground))
        })
        .count()
}

impl Chats {
    /// Running or submitted turns, observed foreground work, and requests for the user.
    pub fn interrupted_by_quit(&self) -> usize {
        interrupted(&recover(&self.slots))
    }

    pub fn request_shutdown(&self) -> Arc<Shutdown> {
        let _slots = recover(&self.slots);
        self.stop_work()
    }

    /// Refuses to interrupt work without consent. The slot lock also admits prompts and new
    /// connections, so none can start between the interruption check and closing admission.
    pub fn request_update_shutdown(&self, allow_interrupt: bool) -> Result<Arc<Shutdown>, usize> {
        let slots = recover(&self.slots);
        let conversations = interrupted(&slots);
        if !allow_interrupt && conversations > 0 {
            return Err(conversations);
        }
        Ok(self.stop_work())
    }

    fn stop_work(&self) -> Arc<Shutdown> {
        self.shutdown.close();
        self.stopping.send_replace(true);
        if let Some(operation) = recover(&self.cli_install).as_ref() {
            operation.cancel();
        }
        self.shutdown.clone()
    }
}
