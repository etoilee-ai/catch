//! The agent Skill in settings, answered as the desktop's commands of the same names answer them
//! (ADR-0015 §6), over the isolated home the server reads.

use catch_domain::BuildChannel;
use catch_engine::agent_skill;
use catch_engine::writer::WriteError;
use serde_json::{Value, json};

use crate::reads::{Engine, ReadError};

pub fn answer(engine: &Engine, method: &str, args: &Value) -> Option<Result<Value, ReadError>> {
    crate::methods::dispatch(METHODS, engine, method, args)
}

crate::methods::methods! { engine;
    "agentSkills" => AgentSkills {} {
        let directories = engine.reads.request().source_directories()?;
        let (host, adapters) = catch_registry::configured_adapters(&engine.host, &directories);
        Ok(json!(agent_skill::profile_overview(&adapters, &host, BuildChannel::current().command(), &engine.data_dir)?))
    },
    "installAgentSkill" => InstallAgentSkill { agent: String } {
        change(engine, agent, true)
    },
    "removeAgentSkill" => RemoveAgentSkill { agent: String } {
        change(engine, agent, false)
    },
}

fn change(engine: &Engine, agent: String, install: bool) -> Result<Value, ReadError> {
    let directories = engine.reads.request().source_directories()?;
    let host = engine.host.clone();
    let written = engine
        .writer
        .write(move |edit| {
            let (host, adapters) = catch_registry::configured_adapters(&host, &directories);
            let command = BuildChannel::current().command();
            Ok(agent_skill::setup(&adapters, &agent).and_then(|setup| {
                if install {
                    edit.install_agent_skill(setup, &host, command)
                } else {
                    agent_skill::remove(setup, &host, command)
                }
            }))
        })
        .map_err(WriteError::Refused)?;
    written.wait()??;
    Ok(Value::Null)
}
