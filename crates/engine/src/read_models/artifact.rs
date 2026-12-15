//! Artifact listing as authorized by the engine's protected-folder policy.

use catch_domain::{Artifact, HostEnv};
use catch_store::Reader;

use crate::EngineError;
use crate::folders::Folders;

pub(crate) use catch_query::artifact::artifact_kind;

pub fn artifacts(
    reader: &Reader,
    host: &HostEnv,
    project_id: Option<&str>,
    instructions: &[&str],
) -> Result<Vec<Artifact>, EngineError> {
    artifacts_in(reader, host, &Folders::read(reader, host)?, project_id, instructions)
}

pub(crate) fn artifacts_in(
    reader: &Reader,
    host: &HostEnv,
    folders: &Folders,
    project_id: Option<&str>,
    instructions: &[&str],
) -> Result<Vec<Artifact>, EngineError> {
    Ok(catch_query::artifact::artifacts(reader, host, project_id, instructions, &|path| {
        folders.readable(path)
    })?)
}
