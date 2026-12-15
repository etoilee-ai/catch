//! Reading a listed artifact to show it in place on the projects page (the design's preview of a
//! document, table, page or picture). Like opening, only files the artifacts list has shown are
//! read, so the UI cannot read any other file; reading never changes the file.

pub(crate) mod document;

#[cfg(test)]
pub(crate) static TEST_PREVIEWS: std::sync::Mutex<()> = std::sync::Mutex::new(());

use std::fs::File;
use std::path::Path;

use base64::Engine as _;
use catch_domain::{ArtifactPreview, HostEnv};
use catch_query::preview::{ReadPrefix, TEXT_LIMIT, read_prefix};

use crate::open::{OpenError, Shown};

/// Pictures are sent whole, so a large one is opened in its own app instead.
const IMAGE_LIMIT: usize = 8 * 1024 * 1024;

const TEXT: &[&str] = &["md", "markdown", "txt", "text", "log", "csv", "tsv", "html", "htm", "json"];
const IMAGES: &[(&str, &str)] = &[
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("gif", "image/gif"),
    ("webp", "image/webp"),
    ("svg", "image/svg+xml"),
];

/// What the pane shows of `path`, a file the artifacts list showed.
pub fn preview_artifact(shown: &Shown, host: &HostEnv, path: &str) -> Result<ArtifactPreview, OpenError> {
    if !shown.contains(path) {
        return Err(OpenError::NotListed(path.to_owned()));
    }
    let file = Path::new(path);
    crate::open::present(path, true, &host.home)?;
    let extension = file.extension().map(|ext| ext.to_string_lossy().to_lowercase()).unwrap_or_default();
    let failed = |err: std::io::Error| {
        crate::open::unreadable(path, &err, |path| crate::folders::refused_by_macos(path, &host.home))
    };
    let read = |limit| File::open(file).and_then(|source| read_prefix(source, limit)).map_err(failed);
    if TEXT.contains(&extension.as_str()) {
        let ReadPrefix { bytes, truncated } = read(TEXT_LIMIT)?;
        // A cut can split a character; what is shown is text, so a broken tail is replaced.
        return Ok(ArtifactPreview::Text { text: String::from_utf8_lossy(&bytes).into_owned(), truncated });
    }
    if let Some((_, mime)) = IMAGES.iter().find(|(ext, _)| *ext == extension) {
        let ReadPrefix { bytes, truncated } = read(IMAGE_LIMIT)?;
        if truncated {
            return Ok(ArtifactPreview::Unavailable);
        }
        let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
        return Ok(ArtifactPreview::Image { data_url: format!("data:{mime};base64,{encoded}") });
    }
    if let Some(format) = document::format(&extension) {
        return File::open(file).and_then(|file| document::preview(file, format)).map_err(failed);
    }
    Ok(ArtifactPreview::Unavailable)
}

#[cfg(test)]
mod tests {
    use catch_domain::{AgentId, Artifact, ArtifactKind, ArtifactPreview, HostEnv};

    use super::preview_artifact;
    use crate::open::{OpenError, Shown};

    fn listed(paths: &[&str]) -> Shown {
        let shown = Shown::default();
        let artifacts: Vec<Artifact> = paths
            .iter()
            .map(|path| Artifact {
                source: catch_domain::ArtifactSource::AgentWrite,
                path: (*path).to_owned(),
                kind: ArtifactKind::Document,
                title: None,
                agent: AgentId("claude-code".into()),
                session_id: "s1".into(),
                project_id: String::new(),
                written_at: None,
                created: true,
                prompt: None,
                missing: false,
                references: Vec::new(),
                references_cut: false,
            })
            .collect();
        shown.record(None, &artifacts);
        shown
    }

    #[test]
    fn listed_documents_and_pictures_are_read_and_nothing_else_is() {
        let _serial = super::TEST_PREVIEWS.lock().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let doc = dir.path().join("plan.md");
        std::fs::write(&doc, "# 方案").unwrap();
        let picture = dir.path().join("shot.png");
        std::fs::write(&picture, [0x89, b'P', b'N', b'G']).unwrap();
        let pdf = dir.path().join("report.pdf");
        std::fs::write(&pdf, "%PDF").unwrap();
        let secret = dir.path().join("secret.md");
        std::fs::write(&secret, "token").unwrap();
        let path = |p: &std::path::Path| p.to_string_lossy().into_owned();
        let shown = listed(&[&path(&doc), &path(&picture), &path(&pdf)]);

        assert_eq!(
            preview_artifact(&shown, &HostEnv::default(), &path(&doc)).unwrap(),
            ArtifactPreview::Text { text: "# 方案".into(), truncated: false }
        );
        assert_eq!(
            preview_artifact(&shown, &HostEnv::default(), &path(&picture)).unwrap(),
            ArtifactPreview::Image { data_url: "data:image/png;base64,iVBORw==".into() }
        );
        assert!(matches!(
            preview_artifact(&shown, &HostEnv::default(), &path(&pdf)).unwrap(),
            ArtifactPreview::DocumentUnavailable { .. }
        ));
        assert!(matches!(
            preview_artifact(&shown, &HostEnv::default(), &path(&secret)),
            Err(OpenError::NotListed(_))
        ));
        std::fs::remove_file(&doc).unwrap();
        assert!(matches!(
            preview_artifact(&shown, &HostEnv::default(), &path(&doc)),
            Err(OpenError::Missing(_))
        ));
    }
}

#[cfg(test)]
mod contract {
    use super::*;
    use catch_domain::{AgentId, Artifact, ArtifactKind};
    use serde_json::json;

    #[test]
    fn ui_contract_document_previews() {
        let _serial = super::TEST_PREVIEWS.lock().unwrap();
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures");
        let dir = tempfile::tempdir().unwrap();
        let shown = Shown::default();
        let mut results = Vec::new();
        for name in
            ["sample.docx", "sample.xlsx", "sample.pptx", "sample.pdf", "encrypted.pdf", "scanned.pdf"]
        {
            let path = dir.path().join(name);
            let bytes = std::fs::read(root.join("document-preview").join(name)).unwrap();
            std::fs::write(&path, &bytes).unwrap();
            let file = std::fs::OpenOptions::new().write(true).open(&path).unwrap();
            file.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000)).unwrap();
            drop(file);
            let artifact = Artifact {
                source: catch_domain::ArtifactSource::AgentWrite,
                path: path.to_string_lossy().into_owned(),
                kind: ArtifactKind::Document,
                title: None,
                agent: AgentId("claude-code".into()),
                session_id: "preview".into(),
                project_id: String::new(),
                written_at: None,
                created: true,
                prompt: None,
                missing: false,
                references: Vec::new(),
                references_cut: false,
            };
            shown.record(None, &[artifact]);
            let result = preview_artifact(&shown, &HostEnv::default(), path.to_str().unwrap()).unwrap();
            assert_eq!(std::fs::read(&path).unwrap(), bytes, "previews must never modify files");
            results.push(json!({ "name": name, "preview": result }));
        }
        let snapshot = root.join("ui-contract/document-previews.json");
        let actual = serde_json::to_string_pretty(&results).unwrap() + "\n";
        if std::env::var_os("UPDATE_UI_CONTRACT").is_some() {
            std::fs::write(&snapshot, &actual).unwrap();
        }
        let expected: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(snapshot).unwrap()).unwrap();
        assert_eq!(serde_json::to_value(results).unwrap(), expected);
    }
}
