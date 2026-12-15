//! Live chat forwards to catch-chat against the scripted agent (ADR-0013).

use catch_chat::Chats;
use serde_json::{Value, json};

use crate::reads::{Engine, ReadError, bad_request};

pub fn answer(engine: &Engine, method: &str, args: &Value) -> Option<Result<Value, ReadError>> {
    crate::methods::dispatch(METHODS, engine, method, args)
}

fn live(engine: &Engine) -> Result<&Chats, ReadError> {
    engine.chats.as_deref().ok_or_else(|| bad_request("this fixture has no live chats"))
}

crate::methods::methods! { engine;
    "chatRedact" => ChatRedact { text: String } {
        let _ = engine;
        Ok(json!(catch_chat::redact_text(&text)))
    },
    "chatReferencePreview" => ChatReferencePreview { scope: catch_domain::ChatFileScope, entry_id: String, target: String, kind: catch_domain::ChatFileReferenceKind } {
        let chats = live(engine)?;
        let adapters = engine.writer.adapters();
        Ok(json!(engine.writer.read(|reader| chats.preview_reference(&adapters, reader, &scope, &entry_id, &target, kind))?))
    },
    "chatFileHistory" => ChatFileHistory { agent: String, session_id: String, runtime_id: Option<String>, path: String } {
        let chats = live(engine)?;
        Ok(json!(engine.writer.read(|reader| chats.file_history(reader, &agent, &session_id, runtime_id.as_deref(), &path))?))
    },
    "chatPrepareHandoff" => ChatPrepareHandoff { agent: String, session_id: String, target: String, text: catch_domain::ChatHandoffText, working_directory: Option<String> } {
        let chats = live(engine)?;
        let adapters = engine.writer.adapters();
        Ok(json!(engine.writer.read(|reader| chats.prepare_handoff(&adapters, reader, &agent, &session_id, &target, &text, working_directory.as_deref()))?))
    },
    "chatStartHandoff" => ChatStartHandoff { id: String } {
        Ok(json!(live(engine)?.start_handoff(&engine.writer.adapters(), &id)?))
    },
    "chatDiscardHandoff" => ChatDiscardHandoff { id: String } {
        live(engine)?.discard_handoff(&id);
        Ok(Value::Null)
    },
    "chatRelays" => ChatRelays {} {
        Ok(json!(engine.writer.read(catch_store::Reader::chat_relays)?))
    },
    "chatCapabilities" => ChatCapabilities {} {
        Ok(json!(engine.chats.as_ref().map(|chats| chats.capabilities(&engine.writer.adapters())).unwrap_or_default()))
    },
    "chatCheckCliUpdate" => ChatCheckCliUpdate { agent: String } {
        Ok(json!(live(engine)?.check_cli_update(&engine.writer.adapters(), &agent)?))
    },
    "chatCliUpdatePlan" => ChatCliUpdatePlan { agent: String } {
        Ok(json!(live(engine)?.cli_update_plan(&engine.writer.adapters(), &agent)?))
    },
    "chatCliInstallPlan" => ChatCliInstallPlan { agent: String } {
        let adapters = engine.writer.adapters();
        if let Some(chats) = engine.chats.as_ref() {
            Ok(json!(chats.cli_install_plan(&adapters, &agent)?))
        } else {
            let adapter = adapters.iter().find(|adapter| adapter.id.as_str() == agent)
                .ok_or_else(|| bad_request("unknown adapter"))?;
            let host = catch_source::cli_host(&engine.host, &adapters);
            let plan = catch_cli_maintenance::install_plan(&host, adapter.into(), &adapter.cli_requirements())
                .map_err(catch_chat::ChatError::from)?;
            Ok(json!(catch_domain::CliInstallView::from(plan)))
        }
    },
    "chatCliAuthStatus" => ChatCliAuthStatus { agent: String } {
        Ok(json!(live(engine)?.cli_auth_status(&engine.writer.adapters(), &agent)?))
    },
    "chatInstallCli" => ChatInstallCli { agent: String, sign_in: bool } {
        Ok(json!(live(engine)?.install_cli(&engine.writer.adapters(), &agent, sign_in)?))
    },
    "chatCancelCliInstall" => ChatCancelCliInstall { agent: String, operation: String } {
        Ok(json!(live(engine)?.cancel_cli_install(&agent, &operation)))
    },
    "chatUpdateCli" => ChatUpdateCli { agent: String, plan_id: String } {
        Ok(json!(live(engine)?.update_cli(&engine.writer.adapters(), &agent, &plan_id)?))
    },
    "chatList" => ChatList {} {
        Ok(json!(engine.chats.as_ref().map(|chats| chats.list()).unwrap_or_default()))
    },
    "chatOpen" => ChatOpen { agent: String, session_id: String } {
        let chats = live(engine)?;
        let adapters = engine.writer.adapters();
        Ok(json!(engine.writer.read(|reader| chats.open(&adapters, reader, &agent, &session_id))?))
    },
    "chatSnapshot" => ChatSnapshot { runtime_id: String } {
        Ok(json!(live(engine)?.snapshot(&runtime_id)?))
    },
    "chatChanges" => ChatChanges { runtime_id: String, cursor: Option<u32> } {
        Ok(json!(live(engine)?.changes(&runtime_id, cursor)?))
    },
    "chatPrompt" => ChatPrompt { runtime_id: String, text: String } {
        live(engine)?.prompt(&runtime_id, &text)?;
        Ok(Value::Null)
    },
    "chatSteer" => ChatSteer { runtime_id: String, turn: u32, text: String } {
        let chats = live(engine)?;
        let waiting = tokio::runtime::Builder::new_current_thread().enable_all().build()
            .map_err(|error| bad_request(error.to_string()))?;
        Ok(json!(waiting.block_on(chats.steer(&runtime_id, turn, text))))
    },
    "chatCancel" => ChatCancel { runtime_id: String } {
        live(engine)?.cancel(&runtime_id)?;
        Ok(Value::Null)
    },
    "chatRespond" => ChatRespond { runtime_id: String, request_id: String, answer_json: String } {
        live(engine)?.respond(&runtime_id, &request_id, &answer_json)?;
        Ok(Value::Null)
    },
    "chatDetail" => ChatDetail { runtime_id: String, entry_id: String, expected_revision: Option<String> } {
        Ok(json!(live(engine)?.detail_versioned(&runtime_id, &entry_id, expected_revision.as_deref())?))
    },
    "chatClose" => ChatClose { runtime_id: String } {
        live(engine)?.close(&runtime_id)?;
        Ok(Value::Null)
    },
}
