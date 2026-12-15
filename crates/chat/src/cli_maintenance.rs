//! The host owns confirmation and session admission; the public client owns maintenance work.
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::Ordering;

use catch_cli_maintenance::{Cancellation, Error, MaintenanceClient, OperationOptions, PlannedUpdate};
use catch_domain::shutdown::Work;
use catch_domain::{
    CliInstallAction, CliInstallPlan, CliInstallProgress, CliInstallView, CliUpdateView, HostEnv,
};
use catch_source::SourceAdapter;

use crate::{ChatError, Chats, recover};

pub(super) struct Context {
    pub host: HostEnv,
    generation: u64,
    current: Option<Snapshot>,
    plans: HashMap<String, Prepared>,
}

struct Prepared {
    id: String,
    plan: PlannedUpdate,
}

#[derive(Clone)]
pub(super) struct Snapshot {
    pub host: Arc<HostEnv>,
    pub client: MaintenanceClient,
    pub generation: u64,
}

impl Context {
    pub fn new(host: HostEnv) -> Self {
        Self { host, generation: 0, current: None, plans: HashMap::new() }
    }

    pub fn replace(&mut self, host: HostEnv) {
        if self.host.home == host.home && self.host.vars == host.vars {
            return;
        }
        self.retire();
        self.host = host;
    }

    fn retire(&mut self) {
        if let Some(snapshot) = self.current.take() {
            snapshot.client.request_shutdown();
        }
        self.plans.clear();
        self.generation += 1;
    }
}

impl Chats {
    pub(super) fn maintenance_snapshot(&self, adapters: &[SourceAdapter]) -> Result<Snapshot, ChatError> {
        let mut context = recover(&self.cli_context);
        self.ensure_running()?;
        let host = catch_source::cli_host(&context.host, adapters);
        if context
            .current
            .as_ref()
            .is_some_and(|old| old.host.home != host.home || old.host.vars != host.vars)
        {
            context.retire();
        }
        // The normalizer needs adapter metadata, which is not available in Chats::new.
        let generation = context.generation;
        Ok(context
            .current
            .get_or_insert_with(|| Snapshot {
                client: MaintenanceClient::with_shutdown(host.clone(), self.shutdown.clone()),
                host: Arc::new(host),
                generation,
            })
            .clone())
    }

    pub(super) fn same_maintenance_context(&self, snapshot: &Snapshot) -> Result<(), ChatError> {
        self.ensure_running()?;
        if recover(&self.cli_context).generation != snapshot.generation {
            return Err(Error::TargetChanged.into());
        }
        Ok(())
    }

    pub(super) fn prepare_cli_update(
        &self,
        adapters: &[SourceAdapter],
        agent: &str,
    ) -> Result<CliUpdateView, ChatError> {
        let (adapter, _) = crate::launch::launch(adapters, agent)?;
        let snapshot = self.maintenance_snapshot(adapters)?;
        let options = OperationOptions { requirements: adapter.cli_requirements(), ..Default::default() };
        // The owned plan preserves the provider, environment and caller policy across IPC calls.
        // https://github.com/etoilee-ai/agent-cli-maintenance/blob/v0.5.0/docs/rust.md#prepared-updates
        let prepared = snapshot.client.prepare_update(adapter.into(), &options)?;
        self.cache_cli_update(&snapshot, agent, prepared)
    }

    pub(super) fn cache_cli_update(
        &self,
        snapshot: &Snapshot,
        agent: &str,
        prepared: PlannedUpdate,
    ) -> Result<CliUpdateView, ChatError> {
        let mut view: CliUpdateView = prepared.plan().installation.plan.clone().into();
        let mut context = recover(&self.cli_context);
        if context.generation != snapshot.generation {
            return Err(Error::TargetChanged.into());
        }
        if !view.plan.automatic || prepared.plan().target_key.is_none() {
            context.plans.remove(agent);
            return Ok(view);
        }
        let existing = context.plans.get(agent).filter(|old| {
            old.plan.plan().target_key == prepared.plan().target_key
                && old.plan.requirements().minimum == prepared.requirements().minimum
                && old.plan.requirements().channel_version == prepared.requirements().channel_version
        });
        let id = existing.map_or_else(
            || format!("cli-plan-{}", self.sequence.fetch_add(1, Ordering::Relaxed)),
            |old| old.id.clone(),
        );
        view.plan_id = Some(id.clone());
        // One plan per registered agent bounds the cache; reads of equal plans retain their ID.
        context.plans.insert(agent.into(), Prepared { id, plan: prepared });
        Ok(view)
    }

    pub(super) fn take_cli_update(&self, agent: &str, id: &str) -> Option<(PlannedUpdate, Snapshot)> {
        let mut context = recover(&self.cli_context);
        if !context.plans.get(agent).is_some_and(|plan| plan.id == id) {
            return None;
        }
        let plan = context.plans.remove(agent)?.plan;
        let snapshot = context.current.as_ref()?.clone();
        Some((plan, snapshot))
    }

    pub(super) fn begin_cli_operation(
        &self,
        agent: &str,
        mut plan: CliInstallView,
        phase: CliInstallProgress,
        snapshot: &Snapshot,
    ) -> Result<OperationGuard<'_>, ChatError> {
        // The host's notifications surround SDK calls and must share their cleanup evidence.
        let work = self.shutdown.admit()?;
        let id = self.sequence.fetch_add(1, Ordering::Relaxed).to_string();
        let cancellation = Cancellation::default();
        plan.phase = Some(phase);
        plan.operation = Some(id.clone());
        *recover(&self.cli_install) =
            Some(crate::cli_install::Operation { agent: agent.into(), plan, cancel: cancellation.clone() });
        let guard = OperationGuard { chats: self, id, cancellation, work };
        if let Err(error) = self.same_maintenance_context(snapshot) {
            guard.cancellation.cancel();
            guard.finish();
            return Err(error);
        }
        (self.changed)();
        Ok(guard)
    }
}

pub(super) struct OperationGuard<'a> {
    chats: &'a Chats,
    id: String,
    pub cancellation: Cancellation,
    work: Work,
}

impl OperationGuard<'_> {
    pub fn progress(&self, phase: CliInstallProgress) {
        let chats = self.chats;
        if let Some(active) = recover(&chats.cli_install).as_mut()
            && active.plan.operation.as_deref() == Some(&self.id)
        {
            active.plan.phase = Some(phase);
        }
        (chats.changed)();
    }

    pub fn finish(self) {
        let Self { chats, id, work, .. } = self;
        if !chats.shutdown.status().unconfirmed {
            let mut active = recover(&chats.cli_install);
            if active.as_ref().and_then(|active| active.plan.operation.as_deref()) == Some(&id) {
                *active = None;
            }
        }
        (chats.changed)();
        work.confirm();
    }
}

pub(super) fn progress_plan(action: CliInstallAction) -> CliInstallView {
    CliInstallPlan { action, publisher: None, source: None, location: None, detail: None }.into()
}
