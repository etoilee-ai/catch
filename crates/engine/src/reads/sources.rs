//! History and source queries shared by the desktop and development transport.

use std::collections::BTreeMap;

use catch_domain::{AgentInfo, ChatDetail, ChatHistoryResponse, SourceHealth, SourceLocation};
use catch_store::Reader;

use super::{ReadError, Reads};
use crate::{health, history};

impl Reads {
    pub fn chat_history(
        &self,
        agent: &str,
        session: &str,
        branch: Option<&str>,
        known_revision: Option<&str>,
    ) -> Result<ChatHistoryResponse, ReadError> {
        let adapters = self.context.writer.adapters();
        let history = self
            .context
            .writer
            .read(|reader| self.context.history.read_scoped(&adapters, reader, agent, session, branch))?;
        Ok(history::conditional_response(history, known_revision))
    }

    pub fn chat_history_detail(
        &self,
        agent: &str,
        session: &str,
        entry: &str,
        branch: Option<&str>,
    ) -> Result<ChatDetail, ReadError> {
        let adapters = self.context.writer.adapters();
        Ok(self
            .context
            .writer
            .read(|reader| history::detail_scoped(&adapters, reader, agent, session, entry, branch))?)
    }

    pub fn chat_history_image(
        &self,
        agent: &str,
        session: &str,
        entry: &str,
        branch: Option<&str>,
    ) -> Result<ChatDetail, ReadError> {
        let adapters = self.context.writer.adapters();
        Ok(self
            .context
            .writer
            .read(|reader| history::image_preview_scoped(&adapters, reader, agent, session, entry, branch))?)
    }

    pub fn source_health(&self, agents: &[AgentInfo]) -> Result<Vec<SourceHealth>, ReadError> {
        let runs = self.context.writer.runs();
        Ok(self.context.writer.read(|reader| health::sources(reader, agents, &runs))?)
    }

    pub fn source_locations(&self) -> Vec<SourceLocation> {
        health::locations(&self.context.writer.adapters())
    }

    pub fn source_directories(&self) -> Result<BTreeMap<String, String>, ReadError> {
        Ok(self.context.writer.read(Reader::source_directories)?)
    }
}
