use super::{Document, Library, Result, file, invalid, journal::Journal};
use std::{collections::BTreeSet, fs, io, path::Path};

use unicode_normalization::UnicodeNormalization;

// A missing file cannot be probed for aliases. Reserve conservatively even on a
// case-sensitive host: the library can live on a different volume or move to one.
// Compare both path components without changing the spelling written to disk.
pub(super) fn reservation(relative: &Path) -> String {
    // A stored slash and the native separator inserted by set_file_name can
    // designate the same reserved document on Windows.
    relative
        .components()
        .collect::<std::path::PathBuf>()
        .to_string_lossy()
        .nfc()
        .flat_map(char::to_lowercase)
        .flat_map(char::to_uppercase)
        .nfc()
        .collect()
}

impl Document {
    fn keep_name(&self, id: &str, proposed: &str) -> bool {
        let Some(name) = self.relative.file_name().and_then(|s| s.to_str()) else { return false };
        if let Some(base) = &self.suggested {
            // Keep the assigned collision number, even if another file has since disappeared.
            return base == proposed || name == proposed;
        }
        // Only migrate legacy names bearing this entry's own hash. A registered custom
        // name (including one without a date) is not a generated filename.
        let Some(key) = id.get(..12) else { return true };
        let Some((_, tail)) = name.rsplit_once(&format!(" - {key}")) else { return true };
        !(tail == ".md"
            || tail
                .strip_prefix(" (")
                .and_then(|s| s.strip_suffix(").md"))
                .is_some_and(|n| n.parse::<u32>().is_ok()))
    }
}

impl Library {
    #[cfg(test)]
    pub(super) fn publish(
        &mut self,
        id: &str,
        project: &str,
        suggested: std::path::PathBuf,
        body: &[u8],
    ) -> Result<()> {
        self.publish_reserved(id, project, suggested, body, &BTreeSet::new())
    }

    #[cfg(test)]
    pub(super) fn publish_reserved(
        &mut self,
        id: &str,
        project: &str,
        suggested: std::path::PathBuf,
        body: &[u8],
        reserved: &BTreeSet<String>,
    ) -> Result<()> {
        let temp = tempfile::tempdir()?;
        let doc = Document {
            project: project.into(),
            relative: suggested,
            digest: super::hash(body),
            inputs: String::new(),
            title: String::new(),
            suggested: None,
        };
        let mut journal = Journal::new(temp.path());
        self.publish_document(&mut journal, id, doc, body, reserved)?;
        journal.checkpoint(self)
    }

    pub(super) fn publish_document(
        &mut self,
        journal: &mut Journal<'_>,
        id: &str,
        mut doc: Document,
        body: &[u8],
        reserved: &BTreeSet<String>,
    ) -> Result<()> {
        let base = doc
            .relative
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| invalid("missing Markdown filename"))?
            .to_owned();
        doc.suggested = Some(base.clone());
        if let Some(old) = self.entries.get(id).filter(|old| old.project == doc.project) {
            doc.relative = old.relative.with_file_name(&base);
            if old.keep_name(id, &base) && self.update_existing(journal, id, old, &mut doc, body)? {
                self.register(id, doc);
                return Ok(());
            }
        }
        self.create_numbered(journal, id, &mut doc, body, reserved)?;
        self.register(id, doc);
        Ok(())
    }

    fn update_existing(
        &self,
        journal: &mut Journal<'_>,
        id: &str,
        old: &Document,
        doc: &mut Document,
        body: &[u8],
    ) -> Result<bool> {
        let path = file(&self.root, &old.relative, true)?;
        let replace = match super::file_hash(&path) {
            Ok(actual) if actual == doc.digest || old.digest == doc.digest => None,
            Ok(actual) if actual == old.digest => Some(true),
            Ok(_) => return Ok(false), // Both changed. Preserve the annotated original.
            Err(e) if e.kind() == io::ErrorKind::NotFound => Some(false),
            Err(e) => return Err(e.into()),
        };
        doc.relative.clone_from(&old.relative);
        if old.suggested.is_none() {
            doc.suggested = None;
        }
        if let Some(replace) = replace {
            journal.write(&self.root, id, doc, body, replace)?;
        }
        Ok(true)
    }

    pub(super) fn register(&mut self, id: &str, doc: Document) {
        if let Some(old) = self.entries.get(id).filter(|old| old.relative != doc.relative).cloned() {
            self.retire(&old);
        }
        self.entries.insert(id.into(), doc);
    }

    fn create_numbered(
        &self,
        journal: &mut Journal<'_>,
        id: &str,
        doc: &mut Document,
        body: &[u8],
        reserved: &BTreeSet<String>,
    ) -> Result<()> {
        let stem = doc
            .relative
            .file_stem()
            .and_then(|s| s.to_str())
            .ok_or_else(|| invalid("missing stem"))?
            .to_owned();
        for n in 1u32.. {
            if n > 1 {
                doc.relative.set_file_name(format!("{stem} ({n}).md"));
            }
            if reserved.contains(&reservation(&doc.relative)) {
                continue;
            }
            let path = super::candidate(&self.root, &doc.relative, true)?;
            // Directories and even dangling links are occupied names. Never follow them.
            match fs::symlink_metadata(&path) {
                Ok(_) => continue,
                Err(e) if e.kind() == io::ErrorKind::NotFound => (),
                Err(e) => return Err(e.into()),
            }
            match journal.write(&self.root, id, doc, body, false) {
                Ok(()) => return Ok(()),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
                Err(e) => return Err(e.into()),
            }
        }
        Err(invalid("too many Markdown files with the same name").into())
    }
}
