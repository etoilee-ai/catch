//! Imports external conversation names after main files have established their identity.
use crate::{Engine, EngineError, ReadFailure, SyncReport};
use catch_domain::{SourceSessionTitle, SyncStage};

pub(crate) struct SessionTitles {
    agent: String,
    titles: Vec<SourceSessionTitle>,
}

impl Engine {
    pub(crate) fn discover_session_titles(&self, report: &mut SyncReport) -> Vec<SessionTitles> {
        // A one-shot collector has no persistent title-index cursor. Foreground sync refreshes
        // external names; projection below still restores names already committed to the archive.
        if self.archive_only {
            return Vec::new();
        }

        self.adapters
            .iter()
            .map(|source| {
                self.steps.begin(SyncStage::Discover, Some(source.id.as_str()));
                let names = source.reader.session_titles();
                for (path, error) in names.failures {
                    report.failures.push(ReadFailure {
                        agent: source.id.clone(),
                        logical_path: path.clone(),
                        path,
                        problem: catch_domain::ReadProblem::System {
                            detail: catch_domain::SystemText::of(&error),
                        },
                        permission_denied: error.kind() == std::io::ErrorKind::PermissionDenied,
                    });
                }
                SessionTitles { agent: source.id.0.clone(), titles: names.titles }
            })
            .collect()
    }

    pub(crate) fn sync_session_titles(&mut self, names: &[SessionTitles]) -> Result<(), EngineError> {
        self.steps.begin(SyncStage::Index, None);
        for source in names {
            self.store.archive_session_titles(&source.agent, &source.titles)?;
        }
        self.store.project_session_titles()?;
        Ok(())
    }
}
