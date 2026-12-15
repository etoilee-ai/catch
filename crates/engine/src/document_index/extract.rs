//! Filesystem work stays off the writer, including metadata and protected-folder probes.
use std::fs::{File, Metadata};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant, UNIX_EPOCH};

use super::Job;

use anydoc::Format;
use catch_domain::{ArtifactPreview, DocumentPreviewFailure};
use catch_query::preview::{TEXT_LIMIT, read_prefix};
use catch_store::{DocumentVersion, is_under};

use crate::breadcrumb::{DocumentLanes, Lane, Work};
use crate::preview::document;

pub(super) const INDEX_VERSION: u32 = 1;

/// Ephemeral per-version backoff: file changes bypass it, removal/recovery forget it.
#[derive(Clone, Copy)]
pub(super) struct Retry {
    pub(super) version: DocumentVersion,
    pub(super) after: Instant,
    delay: Duration,
}

impl Retry {
    fn next(previous: Option<Self>, version: DocumentVersion, now: Instant) -> Self {
        let delay = previous
            .filter(|retry| retry.version == version)
            .map_or(Duration::from_secs(30), |retry| (retry.delay * 2).min(Duration::from_secs(300)));
        Self { version, after: now + delay, delay }
    }
}

pub(super) enum Outcome {
    Unchanged,
    /// Nothing to index for now: not admitted, unreadable or changing while it was read.
    Remove,
    /// The file is not there any more.
    Gone,
    Retry(Retry),
    Indexed(DocumentVersion, Option<String>),
}

pub(super) fn supported(path: &str) -> bool {
    extension(Path::new(path)).is_some_and(|extension| {
        matches!(extension.as_str(), "md" | "markdown" | "txt" | "html" | "htm")
            || document::format(&extension).is_some()
    })
}

fn extension(path: &Path) -> Option<String> {
    Some(path.extension()?.to_string_lossy().to_ascii_lowercase())
}

fn version(metadata: &Metadata) -> Option<DocumentVersion> {
    if !metadata.is_file() {
        return None;
    }
    let modified = metadata.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    Some(DocumentVersion {
        size: i64::try_from(metadata.len()).ok()?,
        modified_secs: i64::try_from(modified.as_secs()).ok()?,
        modified_nanos: modified.subsec_nanos(),
        index_version: INDEX_VERSION,
    })
}

pub(super) fn extract(
    job: &Job,
    now: Instant,
    may_read: &impl Fn(&Path) -> bool,
    excluded: &[String],
    lanes: &DocumentLanes,
) -> Outcome {
    let path = Path::new(&job.path);
    if !may_read(path) {
        return Outcome::Remove;
    }
    let canonical = match path.canonicalize() {
        Ok(canonical) => canonical,
        Err(error) => return unavailable(&error),
    };
    if !may_read(&canonical) || excluded.iter().any(|dir| is_under(&canonical.to_string_lossy(), dir)) {
        return Outcome::Remove;
    }
    let observed = match path.metadata() {
        Ok(metadata) => version(&metadata),
        Err(error) => return unavailable(&error),
    };
    let Some(observed) = observed else { return Outcome::Remove };
    if job.previous == Some(observed)
        || job.isolated == Some(observed)
        || job.retry.is_some_and(|retry| retry.version == observed && now < retry.after)
    {
        return Outcome::Unchanged;
    }
    let Ok(file) = File::open(path) else { return Outcome::Remove };
    if file.metadata().ok().as_ref().and_then(version) != Some(observed) {
        return Outcome::Remove;
    }
    // Extraction runs code over a file Catch does not control; the breadcrumb tells the next
    // launch when it ended the process.
    let work = Work::document(&job.path, observed);
    let extension = extension(path).unwrap_or_default();
    let text = match document::format(&extension) {
        Some(format) => convert(file, format, work, &lanes.conversion),
        None => {
            let _working = lanes.text.begin(work);
            #[cfg(test)]
            crate::breadcrumb::exit_if_asked("document");
            read_text(file, &extension)
        }
    };
    if path.metadata().ok().as_ref().and_then(version) != Some(observed) {
        return Outcome::Remove;
    }
    match text {
        Ok(text) => Outcome::Indexed(observed, text),
        Err(()) => Outcome::Retry(Retry::next(job.retry, observed, now)),
    }
}

/// Why a file could not be looked at: gone, or only unreadable for now.
fn unavailable(error: &std::io::Error) -> Outcome {
    if error.kind() == std::io::ErrorKind::NotFound { Outcome::Gone } else { Outcome::Remove }
}

/// Converts in the background slot. A conversion an earlier job left running past its wait still
/// has the slot and its breadcrumb in the lane, so this one waits for a retry and writes nothing.
fn convert(file: File, format: Format, work: Work, lane: &Arc<Lane>) -> Result<Option<String>, ()> {
    if document::background_busy() {
        return Err(());
    }
    // The conversion keeps the breadcrumb until it ends, even after the wait for it.
    let working = lane.begin(work);
    #[cfg(test)]
    crate::breadcrumb::exit_if_asked("document");
    match document::background_preview(file, format, working).map_err(|_| ())? {
        ArtifactPreview::Document { text, .. } => Ok(Some(text)),
        ArtifactPreview::DocumentUnavailable {
            reason:
                DocumentPreviewFailure::Busy
                | DocumentPreviewFailure::TimedOut
                | DocumentPreviewFailure::ConversionFailed,
            ..
        } => Err(()),
        _ => Ok(None),
    }
}

fn read_text(file: File, extension: &str) -> Result<Option<String>, ()> {
    if file.metadata().map_err(|_| ())?.len() > document::INPUT_LIMIT as u64 {
        return Ok(None);
    }
    let prefix = read_prefix(file, TEXT_LIMIT).map_err(|_| ())?;
    let mut text = String::from_utf8_lossy(&prefix.bytes).into_owned();
    if matches!(extension, "html" | "htm") {
        let document = dom_query::Document::from(text.as_str());
        document.select("script, style, template, noscript").remove();
        text = document.root().formatted_text().to_string();
    }
    text.truncate(text.floor_char_boundary(TEXT_LIMIT));
    Ok((!text.trim().is_empty()).then_some(text))
}
