//! Desktop search with the engine's protected-folder policy.

use catch_domain::{HostEnv, SearchResults};
use catch_store::Reader;

use crate::EngineError;
use crate::folders::Folders;

pub struct Search(catch_query::search::Search);

impl Search {
    pub fn new(instructions: Vec<&'static str>) -> Self {
        Self(catch_query::search::Search::new(instructions))
    }

    pub fn find(&self, reader: &Reader, host: &HostEnv, query: &str) -> Result<SearchResults, EngineError> {
        self.find_with_bodies(reader, host, query, false)
    }

    pub fn all_artifacts(
        &self,
        reader: &Reader,
        host: &HostEnv,
        query: &str,
    ) -> Result<Vec<catch_domain::ArtifactHit>, EngineError> {
        Ok(self.0.all_artifacts(reader, host, query, &Folders::read_policy(reader, host)?)?)
    }

    pub fn find_with_bodies(
        &self,
        reader: &Reader,
        host: &HostEnv,
        query: &str,
        bodies: bool,
    ) -> Result<SearchResults, EngineError> {
        Ok(self.0.find_with_bodies(reader, host, query, bodies, || Folders::read_policy(reader, host))?)
    }
}
