use serde::{Deserialize, Serialize};

use crate::{AgentId, SystemText};

/// What settings show of the Markdown library Skill (ADR-0015 §6).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct AgentSkills {
    /// The channel-specific Skill folder name.
    pub command: String,
    /// Only a currently accessible directory with a readable guide can be shared with an agent.
    pub library: Option<String>,
    /// Each agent Catch reads, in the order it lists them.
    pub agents: Vec<AgentSkill>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct AgentSkill {
    pub agent: AgentId,
    /// The folder the Skill goes in, inside the configuration directory the agent reads.
    pub folder: String,
    pub state: SkillState,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SkillState {
    /// Nothing of the command's name is in the agent's skills folder.
    Absent,
    /// The agent's configuration directory does not exist, so the agent has not run here and
    /// Catch does not set it up.
    NoConfigDirectory,
    /// Catch's copy, as this app writes it.
    Installed,
    /// A managed copy that requires an explicit update, including legacy command-based Skills.
    Outdated,
    /// A folder Catch did not write, or one changed since; Catch leaves it as it is.
    Foreign,
    /// `path`, the folder or something in it, could not be read, so whose the folder is cannot be
    /// told and Catch changes nothing there. `detail` is the system's words.
    Unreadable { path: String, detail: SystemText },
}
