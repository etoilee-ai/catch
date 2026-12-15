//! Update the reviewed CLI selection only after explicit user intent.
use catch_cli_maintenance::{Error, ExecutionOptions, Maintenance, Phase, Stage};
use catch_domain::{
    CliInstallAction, CliInstallPhase, CliMaintenanceBlocked, CliUpdateFailure, CliUpdateResult,
    CliUpdateView, SystemText,
};
use catch_source::SourceAdapter;

use crate::{ChatError, Chats, launch, recover};

pub(super) enum ConnectionConflict {
    Active,
    Closing,
}

impl Chats {
    pub fn cli_update_plan(
        &self,
        adapters: &[SourceAdapter],
        agent: &str,
    ) -> Result<CliUpdateView, ChatError> {
        self.ensure_running()?;
        let plan = self.prepare_cli_update(adapters, agent)?;
        self.with_update_blockers(adapters, agent, plan)
    }

    pub(super) fn with_update_blockers(
        &self,
        adapters: &[SourceAdapter],
        agent: &str,
        mut plan: CliUpdateView,
    ) -> Result<CliUpdateView, ChatError> {
        let host = self.maintenance_snapshot(adapters)?.host;
        if self.cli_maintenance.try_read().is_err() || Maintenance::is_busy(&host)? {
            plan.blocked = Some(CliMaintenanceBlocked::Updating);
        } else if self.connection_conflict(agent, false).is_some() {
            plan.blocked = Some(CliMaintenanceBlocked::ActiveChats);
        }
        Ok(plan)
    }

    pub fn update_cli(
        &self,
        adapters: &[SourceAdapter],
        agent: &str,
        plan_id: &str,
    ) -> Result<CliUpdateResult, ChatError> {
        self.ensure_running()?;
        let Ok(_maintenance) = self.cli_maintenance.try_write() else {
            let failure = if self.cli_maintenance.try_read().is_ok() {
                CliUpdateFailure::Starting
            } else {
                CliUpdateFailure::Updating
            };
            return Ok(failed(failure, None));
        };
        if self.connection_conflict(agent, false).is_some() {
            return Ok(failed(CliUpdateFailure::ActiveChats, None));
        }
        let (adapter, _) = launch::launch(adapters, agent)?;
        let Some((prepared, snapshot)) = self.take_cli_update(agent, plan_id) else {
            return Ok(failed(CliUpdateFailure::PlanChanged, None));
        };
        // An external or background update may have landed while confirmation was open.
        if let Some(latest) = &prepared.requirements().channel_version {
            let selected = snapshot.client.inspect(adapter.into(), &Default::default())?;
            self.same_maintenance_context(&snapshot)?;
            if selected.version.cmp_precedence(latest).is_ge() {
                return Ok(failed(CliUpdateFailure::PlanChanged, None));
            }
        }
        let plan = crate::cli_maintenance::progress_plan(CliInstallAction::Update);
        let operation =
            match self.begin_cli_operation(agent, plan, CliInstallPhase::Verifying.into(), &snapshot) {
                Ok(operation) => operation,
                Err(ChatError::Shutdown(reason)) => return Err(reason.into()),
                Err(_) => return Ok(failed(CliUpdateFailure::PlanChanged, None)),
            };
        let options = ExecutionOptions { cancellation: operation.cancellation.clone(), ..Default::default() };
        let outcome = prepared.execute(options, |phase| {
            operation.progress(
                match phase {
                    Phase::Update => CliInstallPhase::Installing,
                    Phase::Inspect | Phase::Verify => CliInstallPhase::Verifying,
                }
                .into(),
            );
        });
        let result = (|| {
            let updated = match outcome {
                Ok(updated) => updated,
                Err(error) => return update_error(error),
            };
            if let Err(error) = self.same_maintenance_context(&snapshot) {
                return context_error(error);
            }
            // Normal launch failures retain the selected and required versions for recovery.
            let verification = self.config(adapters, agent);
            if let Err(error) = self.same_maintenance_context(&snapshot) {
                return context_error(error);
            }
            if let Err(error) = verification {
                return match error {
                    ChatError::Shutdown(_) => Err(error),
                    error => Ok(failed(CliUpdateFailure::VerificationFailed, Some(error.to_string()))),
                };
            }
            if !updated.after.satisfies_requirements() {
                return Ok(failed(
                    CliUpdateFailure::VerificationFailed,
                    Some(format!(
                        "CLI {} does not meet requirements (minimum {:?}, channel {:?})",
                        updated.after.installation.version,
                        updated.after.minimum,
                        updated.after.channel_version
                    )),
                ));
            }
            Ok(CliUpdateResult {
                version: Some(updated.after.installation.version.to_string()),
                failure: None,
                detail: None,
            })
        })();
        operation.finish();
        result
    }

    pub(super) fn connection_conflict(&self, agent: &str, signing_in: bool) -> Option<ConnectionConflict> {
        // The lock order matches connection startup, which records its process under the slot lock.
        let slots = recover(&self.slots);
        let allows_login = |slot: &crate::Slot| {
            let view = slot.live.summary();
            signing_in && view.phase == catch_domain::ChatPhase::Failed && view.auth_required
        };
        let mut processes = recover(&self.cli_processes);
        processes.retain(|p| !p.completion.is_confirmed());
        let active = slots.values().any(|slot| {
            !slot.control.is_closed() && slot.live.summary().agent == agent && !allows_login(slot)
        });
        if active {
            return Some(ConnectionConflict::Active);
        }
        processes
            .iter()
            .any(|p| p.agent == agent && !slots.get(&p.runtime_id).is_some_and(allows_login))
            .then_some(ConnectionConflict::Closing)
    }

    pub(super) fn track_cli_process(
        &self,
        agent: &str,
        runtime_id: &str,
        completion: catch_domain::shutdown::Completion,
    ) {
        let mut processes = recover(&self.cli_processes);
        processes.retain(|p| !p.completion.is_confirmed());
        processes.push(crate::CliProcess { agent: agent.into(), runtime_id: runtime_id.into(), completion });
    }
}

fn context_error(error: ChatError) -> Result<CliUpdateResult, ChatError> {
    match error {
        ChatError::Shutdown(_) => Err(error),
        _ => Ok(failed(CliUpdateFailure::PlanChanged, None)),
    }
}

fn update_error(error: Error) -> Result<CliUpdateResult, ChatError> {
    let failure = match error.root() {
        Error::Shutdown(_) => return Err(error.into()),
        _ if matches!(error.stage(), Some(Stage::Verify)) => CliUpdateFailure::VerificationFailed,
        Error::TargetChanged => CliUpdateFailure::PlanChanged,
        Error::Manual(_) => CliUpdateFailure::ManualRequired,
        Error::Busy => CliUpdateFailure::Updating,
        Error::TimedOut | Error::HomebrewConfirmationTimedOut(_) => CliUpdateFailure::TimedOut,
        Error::Verification(_) | Error::Probe(_) => CliUpdateFailure::VerificationFailed,
        _ => CliUpdateFailure::Failed,
    };
    Ok(failed(failure, Some(error.to_string())))
}

fn failed(failure: CliUpdateFailure, detail: Option<String>) -> CliUpdateResult {
    CliUpdateResult {
        version: None,
        failure: Some(failure),
        detail: detail.map(|text| SystemText::verbatim(catch_redact::redact(&text).text)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use catch_domain::shutdown::ShutdownError;

    #[test]
    fn update_result_retains_verification_and_cleanup_classification() {
        let error = Error::TimedOut.at_stage(Stage::Verify);
        assert_eq!(update_error(error).unwrap().failure, Some(CliUpdateFailure::VerificationFailed));
        let cleanup = Error::Shutdown(ShutdownError::Unconfirmed).at_stage(Stage::Verify);
        assert!(matches!(update_error(cleanup), Err(ChatError::Shutdown(ShutdownError::Unconfirmed))));
    }
}
