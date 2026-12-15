//! Keeps store mutation out of synchronous read models (ADR-0012).

use std::collections::BTreeMap;
use std::path::Path;

use crate::{process, rust_literals};

pub fn check(root: &Path) -> Result<(), String> {
    let mut files = BTreeMap::new();
    for path in process::repo_files(root)? {
        if !path.starts_with("crates/query/src/") || !path.ends_with(".rs") {
            continue;
        }
        let source = std::fs::read_to_string(root.join(&path)).map_err(|error| format!("{path}: {error}"))?;
        let file = rust_literals::read_naming(&path, &source, "Writer")?;
        files.insert(path, file);
    }
    reject_writer(&files)
}

fn reject_writer(files: &BTreeMap<String, rust_literals::RustFile>) -> Result<(), String> {
    let tests: Vec<_> = files.values().flat_map(|file| &file.test_modules).collect();
    if let Some((path, _)) = files.iter().find(|(path, file)| {
        file.names_identifier && !tests.iter().any(|module| rust_literals::in_module(module, path))
    }) {
        return Err(format!(
            "{path}: catch-query uses Reader; keep Writer in the store and engine (ADR-0012)"
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writer_backed_fixtures_are_allowed_only_in_test_code() {
        let mut files = BTreeMap::new();
        for (path, text) in [
            ("src/lib.rs", "mod history; #[cfg(all(test, unix))] mod fixtures;"),
            ("src/fixtures.rs", "use catch_store::Writer;"),
            ("src/history.rs", "#[cfg(test)] mod tests { use catch_store::Writer; }"),
        ] {
            files.insert(path.to_owned(), rust_literals::read_naming(path, text, "Writer").unwrap());
        }
        assert!(reject_writer(&files).is_ok());

        let path = "src/production.rs";
        let source = "fn keep() { use catch_store::Writer as Store; }";
        files.insert(path.to_owned(), rust_literals::read_naming(path, source, "Writer").unwrap());
        assert!(reject_writer(&files).unwrap_err().starts_with(path));
    }
}
