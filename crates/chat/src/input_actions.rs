//! Explicit interactive and automation entrances share admission and live delivery.
use crate::{ChatError, Chats, Control, input, runtime, validate_prompt};
use catch_domain::{ChatPhase, ChatSteerOutcome};
use tokio::sync::oneshot;

impl Chats {
    pub fn prompt(&self, id: &str, text: &str) -> Result<(), ChatError> {
        self.submit_prompt(id, text, catch_domain::InputOrigin::Interactive)
    }

    /// Explicit automation must call this entrypoint; ordinary UI sends cannot choose an origin.
    pub fn prompt_automated(&self, id: &str, text: &str) -> Result<(), ChatError> {
        self.submit_prompt(id, text, catch_domain::InputOrigin::Automated)
    }

    fn submit_prompt(
        &self,
        id: &str,
        text: &str,
        origin: catch_domain::InputOrigin,
    ) -> Result<(), ChatError> {
        validate_prompt(text)?;
        self.with(id, |slot| {
            self.ensure_running()?;
            slot.live.edit(|s| {
                if s.view.phase != ChatPhase::Ready {
                    return Err(ChatError::Issue(catch_domain::ChatIssue::NotReady));
                }
                // Change phase before enqueueing, so two UI sends cannot submit the same turn.
                s.view.turn += 1;
                s.prompt(text)?;
                s.view.phase = ChatPhase::Running;
                s.view.stop_reason = None;
                Ok(())
            })?;
            slot.control
                .send(Control::Prompt(input::Submission::new(text.into(), origin)))
                .map_err(|_| ChatError::Issue(catch_domain::ChatIssue::DeliveryUnknown))
        })
    }

    pub async fn steer(&self, id: &str, turn: u32, text: String) -> ChatSteerOutcome {
        self.submit_steer(id, turn, text, catch_domain::InputOrigin::Interactive).await
    }

    pub async fn steer_automated(&self, id: &str, turn: u32, text: String) -> ChatSteerOutcome {
        self.submit_steer(id, turn, text, catch_domain::InputOrigin::Automated).await
    }

    async fn submit_steer(
        &self,
        id: &str,
        turn: u32,
        text: String,
        origin: catch_domain::InputOrigin,
    ) -> ChatSteerOutcome {
        if let Err(error) = validate_prompt(&text) {
            return error.into();
        }
        match self.with(id, |slot| {
            self.ensure_running()?;
            let view = slot.live.summary();
            if !view.can_steer || view.phase != ChatPhase::Running || turn != view.turn {
                return Err(runtime::steer_unavailable());
            }
            let (reply, receive) = oneshot::channel();
            slot.control
                .send(Control::Steer { turn, submission: input::Submission::new(text, origin), reply })
                .map_err(|_| ChatError::Issue(catch_domain::ChatIssue::AgentStopped))?;
            Ok(receive)
        }) {
            Ok(receive) => receive.await.unwrap_or_else(|_| runtime::unconfirmed_steer()),
            Err(error) => error.into(),
        }
    }
}
