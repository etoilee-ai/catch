//! An explicit CLI update's plan and outcome. Commands are display-only; the core rediscovers
//! the installation before execution and accepts no executable or arguments from the webview.

use serde::Serialize;

pub use agent_cli_contract::{CliUpdateCommand, CliUpdateMethod, CliUpdatePlan, CliUpdateReason};

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct CliVersionCheck {
    pub current: String,
    pub latest: String,
    pub available: bool,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct CliUpdateView {
    /// Only present after an explicit, successful channel lookup.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub check: Option<CliVersionCheck>,
    #[serde(flatten)]
    pub plan: CliUpdatePlan,
    pub blocked: Option<crate::CliMaintenanceBlocked>,
    /// Identifies the prepared update the user can explicitly execute once.
    pub plan_id: Option<String>,
}

impl From<CliUpdatePlan> for CliUpdateView {
    fn from(plan: CliUpdatePlan) -> Self {
        Self { plan, check: None, blocked: None, plan_id: None }
    }
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct CliUpdateResult {
    /// Actual selected version after verification, never inferred from a release listing.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub failure: Option<CliUpdateFailure>,
    /// The system's own diagnostic, shown only behind details.
    pub detail: Option<crate::SystemText>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum CliUpdateFailure {
    ManualRequired,
    ActiveChats,
    Starting,
    Updating,
    PlanChanged,
    Failed,
    TimedOut,
    VerificationFailed,
}
