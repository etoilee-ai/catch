//! Offline document conversion with bounded admission, reads and UI waiting time.

use std::fs::File;
use std::io::{self, Cursor};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::Duration;

use anydoc::{ConvertError, Format};
use catch_domain::{ArtifactPreview, DocumentPreviewFailure};
use catch_query::preview::{TEXT_LIMIT, read_prefix};

pub(crate) const INPUT_LIMIT: usize = 8 * 1024 * 1024;
const ENTRY_LIMIT: u64 = 8 * 1024 * 1024;
const ARCHIVE_LIMIT: u64 = 32 * 1024 * 1024;
const ENTRY_COUNT: usize = 2_048;
const WAIT: Duration = Duration::from_secs(5);
static ACTIVE: AtomicBool = AtomicBool::new(false);
static BACKGROUND: AtomicBool = AtomicBool::new(false);

/// The slot belongs to the worker until it actually exits, including after the caller times out.
struct Admission(&'static AtomicBool);

impl Drop for Admission {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

pub(crate) fn format(extension: &str) -> Option<Format> {
    match extension {
        "docx" => Some(Format::Docx),
        "xlsx" => Some(Format::Excel),
        "pptx" => Some(Format::Pptx),
        "pdf" => Some(Format::Pdf),
        _ => None,
    }
}

pub(crate) fn preview(file: File, format: Format) -> io::Result<ArtifactPreview> {
    preview_with(file, format, &ACTIVE, ())
}

/// Indexing has one separately bounded slot so it cannot refuse a user-initiated preview. `keep`
/// lives as long as the conversion, which can go on after the wait for it ends.
pub(crate) fn background_preview(
    file: File,
    format: Format,
    keep: impl Send + 'static,
) -> io::Result<ArtifactPreview> {
    preview_with(file, format, &BACKGROUND, keep)
}

/// Whether a background conversion still runs, perhaps after the wait for it ended.
pub(crate) fn background_busy() -> bool {
    BACKGROUND.load(Ordering::Acquire)
}

fn preview_with(
    file: File,
    format: Format,
    active: &'static AtomicBool,
    keep: impl Send + 'static,
) -> io::Result<ArtifactPreview> {
    let metadata = file.metadata()?;
    let size_bytes = metadata.len();
    let modified_at = metadata.modified().ok().and_then(|time| {
        time.duration_since(std::time::UNIX_EPOCH).ok().and_then(|d| i64::try_from(d.as_millis()).ok())
    });
    let unavailable = |reason| ArtifactPreview::DocumentUnavailable { reason, size_bytes, modified_at };
    if size_bytes > INPUT_LIMIT as u64 {
        return Ok(unavailable(DocumentPreviewFailure::TooLarge));
    }
    let result = run(active, WAIT, move || {
        let _keep = keep;
        let read = read_prefix(file, INPUT_LIMIT)?;
        Ok(if read.truncated { Err(DocumentPreviewFailure::TooLarge) } else { convert(&read.bytes, format) })
    });
    match result {
        Ok(Ok(Ok((text, truncated)))) => Ok(ArtifactPreview::Document { text, truncated }),
        Ok(Err(error)) => Err(error),
        Ok(Ok(Err(reason))) | Err(reason) => Ok(unavailable(reason)),
    }
}

fn run<T: Send + 'static>(
    active: &'static AtomicBool,
    wait: Duration,
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, DocumentPreviewFailure> {
    active
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .map_err(|_| DocumentPreviewFailure::Busy)?;
    let admission = Admission(active);
    let (send, receive) = mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("document-preview".into())
        .spawn(move || {
            let admission = admission;
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(work))
                .map_err(|_| DocumentPreviewFailure::ConversionFailed);
            drop(admission);
            let _ = send.send(result);
        })
        .map_err(|_| DocumentPreviewFailure::ConversionFailed)?;
    receive.recv_timeout(wait).map_err(|error| match error {
        mpsc::RecvTimeoutError::Timeout => DocumentPreviewFailure::TimedOut,
        mpsc::RecvTimeoutError::Disconnected => DocumentPreviewFailure::ConversionFailed,
    })?
}

/// Leaves a background conversion running past its wait, holding `keep`, until the returned
/// sender sends.
#[cfg(test)]
pub(crate) fn stall_background(keep: impl Send + 'static) -> mpsc::SyncSender<()> {
    let (finish, wait) = mpsc::sync_channel::<()>(0);
    let stalled = run(&BACKGROUND, Duration::ZERO, move || {
        let _keep = keep;
        let _ = wait.recv();
    });
    assert_eq!(stalled, Err(DocumentPreviewFailure::TimedOut));
    finish
}

fn convert(bytes: &[u8], format: Format) -> Result<(String, bool), DocumentPreviewFailure> {
    // Encrypted OOXML is an OLE container; let anydoc classify it without opening a ZIP.
    if format != Format::Pdf && !bytes.starts_with(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) {
        check_archive(bytes)?;
    }
    let mut text = anydoc::to_markdown_bytes(bytes, format).map_err(|error| match error {
        ConvertError::Encrypted => DocumentPreviewFailure::Encrypted,
        ConvertError::NeedsOcr { .. } => DocumentPreviewFailure::NeedsOcr,
        ConvertError::ResourceLimit { .. } => DocumentPreviewFailure::TooLarge,
        _ => DocumentPreviewFailure::ConversionFailed,
    })?;
    if text.trim().is_empty() {
        return Err(DocumentPreviewFailure::NoText);
    }
    let truncated = text.len() > TEXT_LIMIT;
    if truncated {
        let mut end = TEXT_LIMIT;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
    }
    Ok((text, truncated))
}

fn check_archive(bytes: &[u8]) -> Result<(), DocumentPreviewFailure> {
    use DocumentPreviewFailure::{ConversionFailed, TooLarge};
    use std::io::Read;
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| ConversionFailed)?;
    if archive.len() > ENTRY_COUNT {
        return Err(TooLarge);
    }
    let mut total = 0;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|_| ConversionFailed)?;
        let cap = ENTRY_LIMIT.min(ARCHIVE_LIMIT - total);
        if entry.size() > cap {
            return Err(TooLarge);
        }
        // Verify actual inflation too; ZIP headers are supplied by the document's author.
        let read =
            io::copy(&mut (&mut entry).take(cap + 1), &mut io::sink()).map_err(|_| ConversionFailed)?;
        if read > cap {
            return Err(TooLarge);
        }
        total += read;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
