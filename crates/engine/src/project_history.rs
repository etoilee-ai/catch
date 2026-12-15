use std::collections::{HashMap, HashSet};

use catch_domain::{HostEnv, Observation, ProjectAssignment, ProjectOverrides};
use catch_store::{FileKey, GroupingSession, HistoricalArchive};

use crate::{Engine, EngineError, project};

impl Engine {
    pub(crate) fn restore_historical_projects(
        &mut self,
        sessions: &[GroupingSession],
        seen: &mut HashMap<String, Observation>,
        markers: &[&str],
    ) -> Result<(), EngineError> {
        let mut pending: HashMap<&str, Vec<&GroupingSession>> = HashMap::new();
        for session in sessions {
            if let Some(cwd) = session.cwd.as_deref()
                && seen.get(cwd).is_some_and(|observation| {
                    project::resolve(observation, &self.host, markers) == ProjectAssignment::Pending
                })
            {
                pending.entry(cwd).or_default().push(session);
            }
        }
        if pending.is_empty() {
            return Ok(());
        }
        let archives: Vec<_> = self.store.historical_channel_archives(&self.host).into_iter()
            .filter_map(|path| match HistoricalArchive::open(&path) {
                Ok(archive) => Some(archive),
                Err(error) => {
                    tracing::warn!(path = %path.display(), %error, "Historical project metadata is unavailable");
                    None
                }
            }).collect();
        if archives.is_empty() {
            return Ok(());
        }
        let mut existing: HashSet<_> = self.store.reader().known_project_roots()?.into_iter().collect();
        for observation in seen.values() {
            if let ProjectAssignment::Project { root } = project::resolve(observation, &self.host, markers) {
                existing.insert(root);
            }
        }
        let overrides = self.store.reader().project_overrides()?;
        for (cwd, sessions) in pending {
            if sessions
                .iter()
                .any(|session| keeps_decision(session, &seen[cwd], &overrides, &self.host, markers))
            {
                continue;
            }
            if let Some(observation) = self.historical_consensus(cwd, &sessions, &archives, markers)?
                && project::historical_root(&observation, &self.host, markers)
                    .is_some_and(|root| existing.contains(&root))
            {
                // The observation is durable evidence, independent of the donor's future lifetime.
                // Current settings are applied normally; none are copied or redirected by recovery.
                self.store.put_observation(&observation, crate::now())?;
                self.remote_roots = None;
                seen.insert(cwd.to_owned(), observation);
            }
        }
        Ok(())
    }

    fn historical_consensus(
        &self,
        cwd: &str,
        sessions: &[&GroupingSession],
        archives: &[HistoricalArchive],
        markers: &[&str],
    ) -> Result<Option<Observation>, EngineError> {
        let mut agreed: Option<(String, Observation)> = None;
        for session in sessions {
            let files = self.store.reader().session_files(&session.agent, &session.session_id)?;
            let keys: Vec<_> =
                files.iter().map(|file| FileKey { agent: &session.agent, path: &file.path }).collect();
            let Some((root, observation)) = candidate(cwd, &keys, archives, &self.host, markers) else {
                return Ok(None);
            };
            if agreed.as_ref().is_some_and(|(previous, _)| previous != &root) {
                return Ok(None);
            }
            agreed = Some((root, observation));
        }
        Ok(agreed.map(|(_, observation)| observation))
    }
}

fn candidate(
    cwd: &str,
    files: &[FileKey<'_>],
    archives: &[HistoricalArchive],
    host: &HostEnv,
    markers: &[&str],
) -> Option<(String, Observation)> {
    let mut agreed: Option<(String, Observation)> = None;
    for archive in archives {
        let observation = match archive.observation(cwd, files) {
            Ok(Some(observation)) if observation.cwd == cwd => observation,
            Ok(_) => continue,
            Err(error) => {
                tracing::warn!(%error, "Historical project evidence could not be read");
                continue;
            }
        };
        let Some(root) = project::historical_root(&observation, host, markers) else { continue };
        if agreed.as_ref().is_some_and(|(previous, _)| previous != &root) {
            return None;
        }
        agreed = Some((root, observation));
    }
    agreed
}

fn keeps_decision(
    session: &GroupingSession,
    observation: &Observation,
    overrides: &ProjectOverrides,
    host: &HostEnv,
    markers: &[&str],
) -> bool {
    if overrides.assigned.contains_key(&(session.agent.clone(), session.session_id.clone())) {
        return true;
    }
    retained_root(session, Some(observation), overrides, host, markers).is_some()
}

pub(crate) fn retained_root(
    session: &GroupingSession,
    observation: Option<&Observation>,
    overrides: &ProjectOverrides,
    host: &HostEnv,
    markers: &[&str],
) -> Option<String> {
    let decided = |root: &String| overrides.hidden.contains(root) || overrides.merged.contains_key(root);
    if let Some(original) =
        observation.and_then(|observation| project::decision_root(observation, host, markers))
    {
        return decided(&original).then_some(original);
    }
    // A projected merge target is not its source. Without ancestor facts, a decision on the
    // working directory itself takes precedence over that projected previous assignment.
    session
        .cwd
        .as_ref()
        .filter(|root| decided(root))
        .or_else(|| session.previous_project.as_ref().filter(|root| decided(root)))
        .cloned()
}

#[cfg(test)]
#[path = "project_history_tests.rs"]
mod tests;
