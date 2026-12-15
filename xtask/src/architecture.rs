//! Keeps the layer table in docs/ARCHITECTURE.md generated from layers.toml.

use std::fmt::Write as _;
use std::path::Path;

use crate::layers::{self, LayersFile};

const DOC: &str = "docs/ARCHITECTURE.md";
const START: &str = "<!-- generated:layers:start (cargo xtask gen) -->";
const END: &str = "<!-- generated:layers:end -->";

pub fn check(root: &Path) -> Result<(), String> {
    let current = read_doc(root)?;
    if rendered(root, &current)? == current {
        Ok(())
    } else {
        Err(format!("{DOC} is out of date with layers.toml; run `cargo xtask gen` and commit the result"))
    }
}

pub fn generate(root: &Path) -> Result<(), String> {
    let current = read_doc(root)?;
    let next = rendered(root, &current)?;
    if next != current {
        std::fs::write(root.join(DOC), next).map_err(|err| format!("cannot write {DOC}: {err}"))?;
        eprintln!("updated {DOC}");
    }
    Ok(())
}

fn read_doc(root: &Path) -> Result<String, String> {
    std::fs::read_to_string(root.join(DOC)).map_err(|err| format!("cannot read {DOC}: {err}"))
}

fn rendered(root: &Path, doc: &str) -> Result<String, String> {
    let start = doc.find(START).ok_or_else(|| format!("{DOC} lacks the marker {START}"))?;
    let end = doc.find(END).ok_or_else(|| format!("{DOC} lacks the marker {END}"))?;
    let table = table(&layers::load(root)?);
    Ok(format!("{}{START}\n{table}{}", &doc[..start], &doc[end..]))
}

fn table(config: &LayersFile) -> String {
    let mut out = String::from("| Layer | Crates | May depend on | Purpose |\n|---|---|---|---|\n");
    for layer in &config.layer {
        let crates: Vec<String> = layer.crates.iter().map(|c| format!("`{c}`")).collect();
        let allowed = match &layer.only {
            Some(only) => only.iter().map(|c| format!("`{c}`")).collect::<Vec<_>>().join(", "),
            None if layer.level == 0 => "nothing".to_owned(),
            None => format!("layers below L{}", layer.level),
        };
        let _ = writeln!(
            out,
            "| L{} {} | {} | {allowed} | {} |",
            layer.level,
            layer.name,
            crates.join(", "),
            layer.purpose
        );
    }
    for rule in &config.forbid {
        let targets: Vec<String> = rule.to.iter().map(|c| format!("`{c}`")).collect();
        let _ = writeln!(
            out,
            "\nForbidden although the layers allow it: `{}` → {} ({}).",
            rule.from,
            targets.join(", "),
            rule.reason
        );
    }
    let tooling: Vec<String> = config.tooling.iter().map(|c| format!("`{c}`")).collect();
    let _ = writeln!(out, "\nOutside the layers (tooling): {}.", tooling.join(", "));
    out
}
