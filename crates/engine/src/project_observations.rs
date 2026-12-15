use catch_domain::{GitEntry, Observation, ObservationStatus, ProjectAssignment};

use crate::{Engine, EngineError, project};

impl Engine {
    pub(crate) fn save_project_observation(
        &mut self,
        fresh: &Observation,
        stored: Option<&Observation>,
        markers: &[&str],
    ) -> Result<(), EngineError> {
        let transition = if fresh.status == ObservationStatus::Resolved {
            let before = stored.map_or_else(
                || project::resolve_unobserved(&fresh.cwd, &self.host),
                |seen| project::resolve(seen, &self.host, markers),
            );
            let before = match before {
                ProjectAssignment::Pending => ProjectAssignment::Project {
                    root: stored
                        .and_then(|seen| project::decision_root(seen, &self.host, markers))
                        .unwrap_or_else(|| fresh.cwd.clone()),
                },
                other => other,
            };
            match (before, project::resolve(fresh, &self.host, markers)) {
                (ProjectAssignment::Project { root: from }, ProjectAssignment::Project { root: to })
                    if from != to =>
                {
                    Some((from, to))
                }
                _ => None,
            }
        } else {
            None
        };
        self.store.put_observation_with_move(
            fresh,
            crate::now(),
            transition.as_ref().map(|(from, to)| (from.as_str(), to.as_str())),
        )?;
        self.remote_roots = None;
        Ok(())
    }

    /// Replay only transitions recorded with a fresh identity, never infer a transition from
    /// historical observations that may describe a now-independent project.
    pub(crate) fn reconcile_project_decisions(&mut self) -> Result<(), EngineError> {
        for (from, to) in self.store.reader().project_identity_moves()? {
            self.store.move_project_decisions(&from, &to)?;
            self.store.finish_project_identity_move(&from, &to)?;
        }
        Ok(())
    }

    /// Shared ancestor facts survive partial recovery and a restart between individual writes.
    pub(crate) fn complete_project_observation(
        &mut self,
        fresh: &mut Observation,
        markers: &[&str],
    ) -> Result<(), EngineError> {
        let incomplete: Vec<_> = fresh
            .levels
            .iter()
            .filter(|level| matches!(level.git, Some(GitEntry::Linked { common_dir: None })))
            .map(|level| level.dir.clone())
            .collect();
        for dir in incomplete {
            for known in self.store.reader().observations_with_level(&dir)? {
                project::complete_from(fresh, &known);
            }
        }
        if fresh.status != ObservationStatus::Resolved {
            return Ok(());
        }
        for level in &fresh.levels {
            if !matches!(level.git, Some(GitEntry::Linked { common_dir: Some(_) })) {
                continue;
            }
            for mut sibling in self.store.reader().observations_with_level(&level.dir)? {
                if sibling.cwd == fresh.cwd {
                    continue;
                }
                let from = project::decision_root(&sibling, &self.host, markers);
                if !project::complete_from(&mut sibling, fresh) {
                    continue;
                }
                let transition = match (from, project::resolve(&sibling, &self.host, markers)) {
                    (Some(from), ProjectAssignment::Project { root: to }) if from != to => Some((from, to)),
                    _ => None,
                };
                self.store.put_observation_with_move(
                    &sibling,
                    crate::now(),
                    transition.as_ref().map(|(from, to)| (from.as_str(), to.as_str())),
                )?;
            }
        }
        Ok(())
    }
}
