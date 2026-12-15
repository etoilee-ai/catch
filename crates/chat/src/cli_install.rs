//! Chat admission and progress belong to the host; installation policy belongs to maintenance.
use catch_cli_maintenance::{Cancellation, Error, OperationOptions, Stage};
use catch_domain::{
    CliInstallAction, CliInstallFailure, CliInstallPhase, CliInstallProgress, CliInstallResult,
    CliInstallView, CliMaintenanceBlocked, SystemText,
};
use catch_source::SourceAdapter;

use crate::{ChatError, Chats, launch, recover};

pub(super) struct Operation {
    pub agent: String,
    pub plan: CliInstallView,
    pub cancel: Cancellation,
}

impl Operation {
    pub(super) fn cancel(&self) {
        self.cancel.cancel();
    }
}

impl Chats {
    pub fn cli_auth_status(
        &self,
        adapters: &[SourceAdapter],
        agent: &str,
    ) -> Result<CliInstallResult, ChatError> {
        self.ensure_running()?;
        let Ok(_admission) = self.cli_maintenance.try_read() else {
            return Ok(failed(CliInstallFailure::Busy, None));
        };
        let (adapter, _) = launch::launch(adapters, agent)?;
        let snapshot = self.maintenance_snapshot(adapters)?;
        let options = OperationOptions { requirements: adapter.cli_requirements(), ..Default::default() };
        let outcome = snapshot.client.auth_status(adapter.into(), &options);
        if self.same_maintenance_context(&snapshot).is_err() {
            self.ensure_running()?;
            return Ok(failed(CliInstallFailure::PlanChanged, None));
        }
        result(outcome)
    }

    pub fn cli_install_plan(
        &self,
        adapters: &[SourceAdapter],
        agent: &str,
    ) -> Result<CliInstallView, ChatError> {
        self.ensure_running()?;
        if let Some(operation) = recover(&self.cli_install).as_ref()
            && operation.agent == agent
        {
            return Ok(operation.plan.clone());
        }
        let Ok(_admission) = self.cli_maintenance.try_read() else {
            let mut view = crate::cli_maintenance::progress_plan(CliInstallAction::Busy);
            view.blocked = Some(CliMaintenanceBlocked::Updating);
            return Ok(view);
        };
        let (adapter, _) = launch::launch(adapters, agent)?;
        let snapshot = self.maintenance_snapshot(adapters)?;
        let options = OperationOptions { requirements: adapter.cli_requirements(), ..Default::default() };
        let mut view: CliInstallView = snapshot.client.plan_install(adapter.into(), &options)?.into();
        self.same_maintenance_context(&snapshot)?;
        if self.connection_conflict(agent, false).is_some() {
            view.blocked = Some(CliMaintenanceBlocked::ActiveChats);
        } else if view.plan.action == CliInstallAction::Update {
            view.plan_id = self.prepare_cli_update(adapters, agent)?.plan_id;
        }
        self.same_maintenance_context(&snapshot)?;
        view.plan.detail =
            view.plan.detail.map(|text| SystemText::verbatim(catch_redact::redact(text.as_str()).text));
        Ok(view)
    }

    // Close removes the slot immediately. A new login may follow before the old process
    // has finished its grace period. Keep admission exclusive until cleanup is confirmed.
    fn install_blocked(&self, agent: &str, signing_in: bool) -> Result<bool, ChatError> {
        use std::time::{Duration, Instant};
        let deadline = Instant::now() + crate::process::EXIT_GRACE * 2;
        loop {
            match self.connection_conflict(agent, signing_in) {
                None => return Ok(false),
                Some(crate::cli_update::ConnectionConflict::Closing)
                    if signing_in && Instant::now() < deadline =>
                {
                    self.ensure_running()?;
                    std::thread::sleep(Duration::from_millis(25));
                }
                Some(_) => return Ok(true),
            }
        }
    }

    /// A cancel from a stale page cannot stop a newer installation, update or login.
    pub fn cancel_cli_install(&self, agent: &str, operation: &str) -> bool {
        if let Some(active) = recover(&self.cli_install).as_ref()
            && active.agent == agent
            && active.plan.operation.as_deref() == Some(operation)
        {
            active.cancel();
            return true;
        }
        false
    }

    pub fn install_cli(
        &self,
        adapters: &[SourceAdapter],
        agent: &str,
        sign_in: bool,
    ) -> Result<CliInstallResult, ChatError> {
        self.ensure_running()?;
        let Ok(_admission) = self.cli_maintenance.try_write() else {
            return Ok(failed(CliInstallFailure::Busy, None));
        };
        if self.install_blocked(agent, sign_in)? {
            return Ok(failed(CliInstallFailure::ActiveChats, None));
        }
        let (adapter, _) = launch::launch(adapters, agent)?;
        let snapshot = self.maintenance_snapshot(adapters)?;
        let mut options = OperationOptions { requirements: adapter.cli_requirements(), ..Default::default() };
        let plan = snapshot.client.plan_install(adapter.into(), &options)?.into();
        let phase = if sign_in { CliInstallProgress::SigningIn } else { CliInstallPhase::Verifying.into() };
        let operation = match self.begin_cli_operation(agent, plan, phase, &snapshot) {
            Ok(operation) => operation,
            Err(ChatError::Shutdown(reason)) => return Err(reason.into()),
            Err(_) => return Ok(failed(CliInstallFailure::PlanChanged, None)),
        };
        options.cancellation = operation.cancellation.clone();
        let outcome = if sign_in {
            snapshot.client.login(adapter.into(), &options)
        } else {
            snapshot
                .client
                .install(adapter.into(), &options, |phase| operation.progress(phase.into()))
                .map(|installed| installed.authentication)
        };
        operation.finish();
        self.ensure_running()?;
        if self.same_maintenance_context(&snapshot).is_err() {
            self.ensure_running()?;
            return Ok(failed(CliInstallFailure::PlanChanged, None));
        }
        result(outcome)
    }
}

fn result(outcome: Result<catch_domain::CliAuthentication, Error>) -> Result<CliInstallResult, ChatError> {
    match outcome {
        Ok(authentication) => {
            Ok(CliInstallResult { failure: None, authentication: Some(authentication), detail: None })
        }
        Err(error) => {
            let failure = match error.root() {
                Error::Shutdown(catch_domain::shutdown::ShutdownError::Stopping) => {
                    CliInstallFailure::Cancelled
                }
                Error::Shutdown(_) => return Err(error.into()),
                _ if matches!(error.stage(), Some(Stage::Verify)) => CliInstallFailure::VerificationFailed,
                Error::ManualLogin(_) => CliInstallFailure::ManualLogin,
                Error::InstallPlan(_) | Error::TargetChanged => CliInstallFailure::PlanChanged,
                Error::Busy => CliInstallFailure::Busy,
                Error::TimedOut | Error::HomebrewConfirmationTimedOut(_) => CliInstallFailure::TimedOut,
                Error::Integrity => CliInstallFailure::Integrity,
                Error::Verification(_) => CliInstallFailure::VerificationFailed,
                _ => CliInstallFailure::Failed,
            };
            Ok(failed(failure, Some(error.to_string())))
        }
    }
}

fn failed(failure: CliInstallFailure, detail: Option<String>) -> CliInstallResult {
    CliInstallResult {
        failure: Some(failure),
        authentication: None,
        detail: detail.map(|text| SystemText::verbatim(catch_redact::redact(&text).text)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use catch_cli_maintenance::CliProbeError;
    use catch_domain::shutdown::ShutdownError;

    #[test]
    fn install_result_retains_verification_and_cleanup_classification() {
        let error = Error::Probe(CliProbeError::VersionInvalid { agent: "test agent".into() })
            .at_stage(Stage::Verify);
        assert_eq!(result(Err(error)).unwrap().failure, Some(CliInstallFailure::VerificationFailed));
        let cleanup = Error::Shutdown(ShutdownError::Unconfirmed).at_stage(Stage::Verify);
        assert!(matches!(result(Err(cleanup)), Err(ChatError::Shutdown(ShutdownError::Unconfirmed))));
    }
}
