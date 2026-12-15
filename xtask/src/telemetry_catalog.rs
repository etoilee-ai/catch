//! Keeps the usage events table in docs/TELEMETRY.md generated from `catch_telemetry::catalog`,
//! so the document lists exactly what the code can send (ADR-0009).

use std::path::Path;

use crate::process;

const DOC: &str = "docs/TELEMETRY.md";
const START: &str = "<!-- generated:usage-events:start (cargo xtask gen) -->";
const END: &str = "<!-- generated:usage-events:end -->";

pub fn check(root: &Path) -> Result<(), String> {
    let current = read_doc(root)?;
    if rendered(&current)? == current {
        Ok(())
    } else {
        Err(format!(
            "{DOC} is out of date with catch_telemetry::catalog; run `cargo xtask gen` and commit it"
        ))
    }
}

pub fn generate(root: &Path) -> Result<(), String> {
    let current = read_doc(root)?;
    let next = rendered(&current)?;
    if next != current {
        std::fs::write(root.join(DOC), next).map_err(|err| format!("cannot write {DOC}: {err}"))?;
        eprintln!("updated {DOC}");
    }
    Ok(())
}

fn read_doc(root: &Path) -> Result<String, String> {
    std::fs::read_to_string(root.join(DOC)).map_err(|err| format!("cannot read {DOC}: {err}"))
}

fn rendered(doc: &str) -> Result<String, String> {
    let start = doc.find(START).ok_or_else(|| format!("{DOC} lacks the marker {START}"))?;
    let end = doc.find(END).ok_or_else(|| format!("{DOC} lacks the marker {END}"))?;
    Ok(format!("{}{START}\n{}{}", &doc[..start], catalog()?, &doc[end..]))
}

fn catalog() -> Result<String, String> {
    let path = std::env::temp_dir().join(format!("catch-usage-catalog-{}.md", std::process::id()));
    let text = path.to_str().ok_or("catalog path is not UTF-8")?;
    process::run(
        "cargo",
        &["run", "--quiet", "--locked", "-p", "catch-telemetry", "--example", "catalog", "--", text],
    )?;
    let table = std::fs::read_to_string(&path).map_err(|err| format!("{}: {err}", path.display()));
    let _ = std::fs::remove_file(&path);
    table
}
