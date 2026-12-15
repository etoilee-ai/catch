//! Bridge the two atomic renames without rewriting the whole manifest for every document.
use super::{Document, Library, Result, candidate, directory, file, invalid, stream_hash};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
};

pub(super) const JOURNAL: &str = "markdown-publications.jsonl";
const PREFIX: &str = ".catch-write-";

#[derive(Serialize, Deserialize)]
struct Intent {
    root: PathBuf,
    id: String,
    doc: Document,
    temporary: String,
    identity: (u64, u64),
}

#[cfg(unix)]
fn identity(file: &File) -> io::Result<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let meta = file.metadata()?;
    Ok((meta.dev(), meta.ino()))
}

#[cfg(windows)]
#[allow(unsafe_code)]
fn identity(file: &File) -> io::Result<(u64, u64)> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle},
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the borrowed file owns a valid handle and info is writable for the call.
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &raw mut info) }?;
    let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    Ok((info.dwVolumeSerialNumber.into(), index))
}

pub(super) struct Journal<'a> {
    data: &'a Path,
    log: Option<File>,
    pending: Vec<Intent>,
}

impl<'a> Journal<'a> {
    pub(super) fn new(data: &'a Path) -> Self {
        Self { data, log: None, pending: Vec::new() }
    }

    pub(super) fn write(
        &mut self,
        root: &Path,
        id: &str,
        doc: &Document,
        body: &[u8],
        replace: bool,
    ) -> io::Result<()> {
        let path = file(root, &doc.relative, true)?;
        let mut tmp = tempfile::Builder::new()
            .prefix(PREFIX)
            .tempfile_in(path.parent().expect("validated project directory"))?;
        let intent = Intent {
            root: root.into(),
            id: id.into(),
            doc: doc.clone(),
            temporary: tmp.path().file_name().expect("named temporary file").to_string_lossy().into_owned(),
            identity: identity(tmp.as_file())?,
        };
        let log = match &mut self.log {
            Some(log) => log,
            None => {
                let mut options = File::options();
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    options.mode(0o600);
                }
                let log = options
                    .write(true)
                    .create_new(true)
                    .open(self.data.join(JOURNAL))
                    .map_err(io::Error::other)?;
                sync_dir(self.data)?;
                self.log.insert(log)
            }
        };
        let mut line = serde_json::to_vec(&intent).map_err(io::Error::other)?;
        line.push(b'\n');
        log.write_all(&line)?;
        log.sync_all()?;
        let pin = tmp.path().with_extension("pin");
        self.pending.push(intent);
        #[cfg(test)]
        super::recovery_tests::fault("body")?;
        tmp.write_all(body)?;
        tmp.as_file().sync_all()?;
        // Keep a second name alive through the manifest checkpoint. A recycled file ID
        // alone must never grant ownership of a byte-identical replacement.
        match fs::hard_link(tmp.path(), &pin) {
            Ok(()) => sync_dir(path.parent().expect("validated project directory"))?,
            Err(e) if links_unavailable(&e) => {
                // Some external volumes cannot pin a file. Publish normally, but never
                // adopt a file on replay without a surviving reference.
            }
            Err(e) => return Err(io::Error::other(e)),
        }
        if replace {
            tmp.persist(path)?;
        } else {
            tmp.persist_noclobber(path)?;
        }
        #[cfg(test)]
        super::recovery_tests::published();
        Ok(())
    }

    pub(super) fn checkpoint(&mut self, lib: &Library) -> Result<()> {
        #[cfg(test)]
        super::recovery_tests::fault("manifest")?;
        if self.log.take().is_none() {
            return lib.save(self.data);
        }
        commit(self.data, lib, &self.pending)?;
        self.pending.clear();
        Ok(())
    }
}

fn links_unavailable(error: &io::Error) -> bool {
    matches!(error.kind(), io::ErrorKind::Unsupported | io::ErrorKind::PermissionDenied)
        // ERROR_INVALID_FUNCTION and ERROR_NOT_SUPPORTED on external volumes.
        || (cfg!(windows) && matches!(error.raw_os_error(), Some(1 | 50)))
}

// Windows has no portable directory flush. Use the same boundary as database backups.
fn sync_dir(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    File::open(path)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

fn commit(data: &Path, lib: &Library, pending: &[Intent]) -> Result<()> {
    let mut parents = std::collections::BTreeSet::new();
    for intent in pending {
        if let Some(path) = intent.destination(lib)? {
            parents.insert(path.parent().expect("validated project directory").to_owned());
        }
    }
    if !parents.is_empty() {
        for parent in &parents {
            sync_dir(parent)?;
        }
        sync_dir(&lib.root)?;
    }
    lib.save(data)?;
    sync_dir(data)?;
    for intent in pending {
        intent.cleanup(lib)?;
    }
    // A surviving private link would retain the body even after a later exclusion.
    for parent in parents {
        sync_dir(&parent)?;
    }
    fs::remove_file(data.join(JOURNAL))?;
    sync_dir(data)?;
    Ok(())
}

pub(super) fn recover(lib: &mut Library, data: &Path) -> Result<()> {
    let path = data.join(JOURNAL);
    match fs::symlink_metadata(&path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Ok(meta) if meta.is_file() => (),
        Ok(_) => return Err(invalid("invalid publication journal").into()),
        Err(e) => return Err(e.into()),
    }
    let bytes = fs::read(&path)?;
    let mut pending = Vec::new();
    for line in bytes.split_inclusive(|b| *b == b'\n') {
        // The log is synced before publication, so a torn tail cannot own a document.
        if line.ends_with(b"\n") {
            let intent: Intent = serde_json::from_slice(line).map_err(io::Error::other)?;
            intent.recover(lib)?;
            pending.push(intent);
        }
    }
    commit(data, lib, &pending)
}

impl Intent {
    fn destination(&self, lib: &Library) -> io::Result<Option<PathBuf>> {
        if self.root != lib.root {
            // A missing manifest starts a fresh library. Never reach into the abandoned root.
            return Ok(None);
        }
        let path = match candidate(&lib.root, &self.doc.relative, false) {
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                directory(&lib.root)?;
                return Ok(None);
            }
            result => result?,
        };
        if !self.temporary.starts_with(PREFIX)
            || Path::new(&self.temporary).file_name() != Some(self.temporary.as_ref())
        {
            return Err(invalid("invalid temporary name"));
        }
        Ok(Some(path))
    }

    fn recover(&self, lib: &mut Library) -> io::Result<()> {
        let Some(path) = self.destination(lib)? else { return Ok(()) };
        let pin = path.with_file_name(&self.temporary).with_extension("pin");
        // Keep the verified reference alive while opening and hashing the destination.
        if let Some(_reference) = self.open_for_replay(&pin)?
            && let Some(published) = self.open_for_replay(&path)?
            && stream_hash(published)? == self.doc.digest
        {
            lib.register(&self.id, self.doc.clone());
        }
        Ok(())
    }

    fn open_for_replay(&self, path: &Path) -> io::Result<Option<File>> {
        if !self.matches(path)? {
            return Ok(None);
        }
        match File::open(path) {
            Ok(file) => Ok((identity(&file)? == self.identity).then_some(file)),
            // A sync client can remove a name or revoke access after publication.
            // Leave an unverifiable document untouched and let the journal retire.
            Err(e) if matches!(e.kind(), io::ErrorKind::NotFound | io::ErrorKind::PermissionDenied) => {
                Ok(None)
            }
            Err(e) => Err(e),
        }
    }

    fn cleanup(&self, lib: &Library) -> io::Result<()> {
        let Some(path) = self.destination(lib)? else { return Ok(()) };
        let tmp = path.with_file_name(&self.temporary);
        // The private temporary file may contain only a prefix of the body.
        for private in [tmp.with_extension("pin"), tmp] {
            if self.matches(&private)? {
                fs::remove_file(private)?;
            }
        }
        Ok(())
    }

    fn matches(&self, path: &Path) -> io::Result<bool> {
        match fs::symlink_metadata(path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(e),
            Ok(meta) if !meta.is_file() => Ok(false),
            #[cfg(unix)]
            Ok(meta) => {
                use std::os::unix::fs::MetadataExt;
                Ok((meta.dev(), meta.ino()) == self.identity)
            }
            #[cfg(windows)]
            Ok(_) => {
                use std::os::windows::fs::OpenOptionsExt;
                let file = File::options().access_mode(0).open(path)?;
                Ok(identity(&file)? == self.identity)
            }
        }
    }
}
