//! The Skill that locates the Markdown library (ADR-0015 §6): what settings
//! show of it, and installing or removing it for one agent when the user asks.

use std::path::{Path, PathBuf};

use catch_domain::{AgentSkills, BuildChannel};
use catch_engine::agent_skill;
use catch_engine::reads::Reads;
use tauri::State;

use super::{CommandError, blocking, read_case};
use crate::sync::Shared;

/// The resource path serves terminal commands only. The Skill shares the channel name.
#[derive(Clone)]
pub struct AppCli {
    command: &'static str,
    path: PathBuf,
}

impl AppCli {
    pub fn in_resources(resources: &Path) -> Self {
        let command = BuildChannel::current().command();
        let file = format!("{command}{}", std::env::consts::EXE_SUFFIX);
        Self { command, path: resources.join("bin").join(file) }
    }

    pub fn command(&self) -> &'static str {
        self.command
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

#[tauri::command]
#[specta::specta]
pub async fn agent_skills(
    shared: State<'_, Shared>,
    cli: State<'_, AppCli>,
) -> Result<AgentSkills, CommandError> {
    let directories = read_case(&shared, Reads::source_directories).await?;
    let (host, command, data) = (shared.host.clone(), cli.command, shared.data_dir.clone());
    blocking(move || {
        let (host, adapters) = catch_registry::configured_adapters(&host, &directories);
        agent_skill::profile_overview(&adapters, &host, command, &data)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn install_agent_skill(
    shared: State<'_, Shared>,
    cli: State<'_, AppCli>,
    agent: String,
) -> Result<(), CommandError> {
    let directories = read_case(&shared, Reads::source_directories).await?;
    let (host, command) = (shared.host.clone(), cli.command);
    super::write(&shared, move |edit| {
        let (host, adapters) = catch_registry::configured_adapters(&host, &directories);
        Ok(agent_skill::setup(&adapters, &agent)
            .and_then(|setup| edit.install_agent_skill(setup, &host, command)))
    })
    .await?
    .map_err(Into::into)
}

#[tauri::command]
#[specta::specta]
pub async fn remove_agent_skill(
    shared: State<'_, Shared>,
    cli: State<'_, AppCli>,
    agent: String,
) -> Result<(), CommandError> {
    let directories = read_case(&shared, Reads::source_directories).await?;
    let (host, command) = (shared.host.clone(), cli.command);
    super::write(&shared, move |_| {
        let (host, adapters) = catch_registry::configured_adapters(&host, &directories);
        Ok(agent_skill::setup(&adapters, &agent).and_then(|setup| agent_skill::remove(setup, &host, command)))
    })
    .await?
    .map_err(Into::into)
}

/// Shows the folder of the agent's Skill selected in Finder or File Explorer, such as one Catch did
/// not write, which the user moves before installing; it is never opened or changed.
#[tauri::command]
#[specta::specta]
pub async fn reveal_agent_skill(
    shared: State<'_, Shared>,
    cli: State<'_, AppCli>,
    agent: String,
) -> Result<(), CommandError> {
    let directories = read_case(&shared, Reads::source_directories).await?;
    let (host, command) = (shared.host.clone(), cli.command);
    blocking(move || {
        let (host, adapters) = catch_registry::configured_adapters(&host, &directories);
        let folder = agent_skill::folder(agent_skill::setup(&adapters, &agent)?, &host, command);
        Ok::<_, CommandError>(catch_engine::open::reveal_observed(&host, &folder)?)
    })
    .await
}
