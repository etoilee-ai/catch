//! First-install decisions are computed by the core, never supplied by the webview.
use serde::Serialize;

pub use agent_cli_contract::{CliAuthentication, CliInstallAction, CliInstallPhase, CliInstallPlan};

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct CliInstallView {
    #[serde(flatten)]
    pub plan: CliInstallPlan,
    pub blocked: Option<CliMaintenanceBlocked>,
    pub phase: Option<CliInstallProgress>,
    /// Identifies the operation a cancel request is allowed to stop.
    pub operation: Option<String>,
    /// Identifies the prepared update shown to the user; present only for an executable update.
    pub plan_id: Option<String>,
}

impl From<CliInstallPlan> for CliInstallView {
    fn from(plan: CliInstallPlan) -> Self {
        Self { plan, blocked: None, phase: None, operation: None, plan_id: None }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum CliMaintenanceBlocked {
    ActiveChats,
    Updating,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum CliInstallProgress {
    SigningIn,
    #[serde(untagged)]
    Maintenance(CliInstallPhase),
}

impl From<CliInstallPhase> for CliInstallProgress {
    fn from(phase: CliInstallPhase) -> Self {
        Self::Maintenance(phase)
    }
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct CliInstallResult {
    pub failure: Option<CliInstallFailure>,
    pub authentication: Option<CliAuthentication>,
    pub detail: Option<crate::SystemText>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum CliInstallFailure {
    ManualLogin,
    PlanChanged,
    Busy,
    ActiveChats,
    Cancelled,
    TimedOut,
    Integrity,
    Failed,
    VerificationFailed,
}
