//! The writer selects the profile for both the manifest and the database.
//! Manifest-only reads remain available without a readable index.
use super::{ReadError, Reads, millis};
use crate::markdown_library::{self, browser};
use catch_domain::{LibraryFolders, MarkdownGeneration};

impl Reads {
    pub fn local_data(
        &self,
        preview: catch_domain::DataPreview,
        dir: Option<&str>,
    ) -> Result<catch_domain::LocalData, ReadError> {
        let writer = &self.context.writer;
        Ok(writer
            .read(|reader| markdown_library::cleanup::inspect(reader, writer.data_dir(), preview, dir))?)
    }

    pub fn markdown_library(&self) -> Result<Option<String>, ReadError> {
        Ok(markdown_library::location(self.context.writer.data_dir())?)
    }

    pub fn markdown_generation(&self) -> Result<MarkdownGeneration, ReadError> {
        Ok(markdown_library::generation(self.context.writer.data_dir())?)
    }

    pub fn library_conversation(&self, agent: &str, session: &str) -> Result<(String, String), ReadError> {
        Ok(browser::conversation(self.context.writer.data_dir(), agent, session)?)
    }

    pub fn library_body(&self, relative: &str) -> Result<String, ReadError> {
        Ok(browser::body(self.context.writer.data_dir(), relative)?)
    }

    pub fn library_folders(&self, project: Option<&str>) -> Result<LibraryFolders, ReadError> {
        let writer = &self.context.writer;
        Ok(writer.read(|reader| browser::folders(reader, writer.data_dir(), project))?)
    }

    pub fn library_documents(&self, folder: &str) -> Result<Vec<String>, ReadError> {
        let writer = &self.context.writer;
        Ok(writer.read(|reader| browser::documents(reader, writer.data_dir(), folder))?)
    }

    pub fn library_today(&self, since: f64) -> Result<Vec<(String, Vec<String>)>, ReadError> {
        let writer = &self.context.writer;
        Ok(writer.read(|reader| browser::today(reader, writer.data_dir(), millis(since)))?)
    }
}
