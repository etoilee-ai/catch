//! Recorded history is shared with native chat through catch-query.

pub use catch_query::history::{
    HistoryCache, HistoryError, conditional_response, detail, detail_scoped, image_preview_scoped, read,
    read_scoped,
};

#[cfg(test)]
mod tests {
    use super::read;
    use catch_domain::{AgentId, Cursor, FileRole, Fingerprint, ParsedRecord};
    use catch_source::{DiscoveredFile, Discovery, RecordStream, SourceAdapter, SourceParser, SourceReader};
    use std::io;
    use std::path::PathBuf;

    mod prompt_links;

    struct ReaderStub;
    impl SourceReader for ReaderStub {
        fn discover(&self) -> Discovery {
            Discovery::default()
        }
        fn open(
            &self,
            _: &DiscoveredFile,
            _: Option<&Cursor>,
        ) -> io::Result<Option<Box<dyn RecordStream + '_>>> {
            Ok(None)
        }
        fn strip_version(&self) -> u32 {
            1
        }
        fn watch_roots(&self) -> Vec<PathBuf> {
            Vec::new()
        }
    }
}
