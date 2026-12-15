use catch_domain::ChatRunEvent;

use super::*;

/// Hands a native chat turn's start or end to the writer for 要处理 (ADR-0007); false when it
/// will not be recorded. A turn that starts while another process holds the writer is not tracked;
/// that conversation stays out of 要处理. The writer keeps what it took until it is written, an
/// ending it cannot take now included, so what this launch shows stays as handed over.
pub fn record_chat_run(app: &AppHandle, event: ChatRunEvent) -> bool {
    let reporting = app.state::<crate::commands::telemetry::Reporting>();
    if let Some(telemetry) = reporting.telemetry() {
        match &event {
            ChatRunEvent::Started { agent, session_id, at } => telemetry.turn_started(agent, session_id, *at),
            // Recorded on a blocking worker: this runs under the chat's state lock.
            ChatRunEvent::Ended { agent, session_id, at, end } => {
                reporting.record(telemetry.finish_turn(agent, session_id, *at, end));
            }
        }
    }
    app.state::<Shared>().writer.record_chat_run(event).is_ok()
}
