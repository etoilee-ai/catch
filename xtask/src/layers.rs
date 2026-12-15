//! Enforces layers.toml: a crate depends only on crates in strictly lower layers.

use std::path::Path;

use serde::Deserialize;

use crate::process;

#[derive(Debug, Deserialize)]
pub struct LayersFile {
    #[serde(default)]
    pub tooling: Vec<String>,
    pub layer: Vec<Layer>,
    #[serde(default)]
    pub forbid: Vec<Forbid>,
}

#[derive(Debug, Deserialize)]
pub struct Forbid {
    pub from: String,
    pub to: Vec<String>,
    pub reason: String,
}

#[derive(Debug, Deserialize)]
pub struct Layer {
    pub level: u32,
    pub name: String,
    pub crates: Vec<String>,
    #[serde(default)]
    pub only: Option<Vec<String>>,
    pub purpose: String,
}

/// A workspace crate and the workspace crates it depends on (any dependency kind).
#[derive(Debug)]
pub struct WorkspaceCrate {
    pub name: String,
    pub deps: Vec<String>,
}

pub fn load(root: &Path) -> Result<LayersFile, String> {
    let text = std::fs::read_to_string(root.join("layers.toml"))
        .map_err(|err| format!("cannot read layers.toml: {err}"))?;
    toml::from_str(&text).map_err(|err| format!("layers.toml: {err}"))
}

pub fn check(root: &Path) -> Result<(), String> {
    let config = load(root)?;
    let crates = workspace_crates(root)?;
    let mut violations = stale_names(&config, &crates);
    violations.extend(evaluate(&config, &crates));
    if violations.is_empty() {
        return Ok(());
    }
    Err(format!(
        "{}\nSee docs/ARCHITECTURE.md#layers; the layers live in layers.toml.",
        violations.join("\n")
    ))
}

fn workspace_crates(root: &Path) -> Result<Vec<WorkspaceCrate>, String> {
    #[derive(Deserialize)]
    struct Metadata {
        packages: Vec<Package>,
    }
    #[derive(Deserialize)]
    struct Package {
        name: String,
        dependencies: Vec<Dependency>,
    }
    #[derive(Deserialize)]
    struct Dependency {
        name: String,
        path: Option<String>,
    }

    let manifest = root.join("Cargo.toml");
    let manifest = manifest.to_str().ok_or("repository path is not UTF-8")?;
    let json = process::output(
        "cargo",
        &["metadata", "--format-version", "1", "--no-deps", "--manifest-path", manifest],
    )?;
    let metadata: Metadata = serde_json::from_str(&json).map_err(|err| format!("cargo metadata: {err}"))?;
    let names: Vec<String> = metadata.packages.iter().map(|p| p.name.clone()).collect();
    Ok(metadata
        .packages
        .into_iter()
        .map(|package| WorkspaceCrate {
            deps: package
                .dependencies
                .into_iter()
                .filter(|dep| dep.path.is_some() && names.contains(&dep.name))
                .map(|dep| dep.name)
                .collect(),
            name: package.name,
        })
        .collect())
}

pub fn matches(pattern: &str, name: &str) -> bool {
    match pattern.strip_suffix('*') {
        Some(prefix) => name.starts_with(prefix),
        None => pattern == name,
    }
}

fn layer_of<'a>(config: &'a LayersFile, name: &str) -> Option<&'a Layer> {
    config.layer.iter().find(|layer| layer.crates.iter().any(|pattern| matches(pattern, name)))
}

/// Every name in layers.toml must still name a workspace crate, so a removed or renamed crate
/// cannot leave a rule behind that silently guards nothing.
fn stale_names(config: &LayersFile, crates: &[WorkspaceCrate]) -> Vec<String> {
    let layers = config.layer.iter().flat_map(|layer| layer.crates.iter().chain(layer.only.iter().flatten()));
    let forbids = config.forbid.iter().flat_map(|rule| std::iter::once(&rule.from).chain(&rule.to));
    let mut stale = Vec::new();
    for pattern in config.tooling.iter().chain(layers).chain(forbids) {
        let message = format!("layers.toml names {pattern}, which matches no workspace crate");
        if !crates.iter().any(|krate| matches(pattern, &krate.name)) && !stale.contains(&message) {
            stale.push(message);
        }
    }
    stale
}

pub fn evaluate(config: &LayersFile, crates: &[WorkspaceCrate]) -> Vec<String> {
    let mut violations = Vec::new();
    for krate in crates {
        if config.tooling.contains(&krate.name) {
            continue;
        }
        let Some(from) = layer_of(config, &krate.name) else {
            violations.push(format!("{} is not assigned to a layer in layers.toml", krate.name));
            continue;
        };
        for dep in &krate.deps {
            let describe = |layer: &Layer| format!("L{} {}", layer.level, layer.name);
            let Some(to) = layer_of(config, dep) else {
                violations.push(format!("{} depends on {dep}, which is not a product crate", krate.name));
                continue;
            };
            if let Some(rule) = config
                .forbid
                .iter()
                .find(|rule| matches(&rule.from, &krate.name) && rule.to.iter().any(|p| matches(p, dep)))
            {
                violations.push(format!("{} depends on {dep}: forbidden, {}", krate.name, rule.reason));
            } else if to.level >= from.level {
                violations.push(format!(
                    "{} ({}) depends on {dep} ({}): a crate may depend only on lower layers",
                    krate.name,
                    describe(from),
                    describe(to)
                ));
            } else if let Some(only) = &from.only
                && !only.iter().any(|pattern| matches(pattern, dep))
            {
                violations.push(format!(
                    "{} ({}) depends on {dep}: this layer may depend only on {}",
                    krate.name,
                    describe(from),
                    only.join(", ")
                ));
            }
        }
    }
    violations
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> LayersFile {
        toml::from_str(
            r#"
            tooling = ["xtask"]
            [[layer]]
            level = 0
            name = "domain"
            crates = ["catch-domain"]
            purpose = ""
            [[layer]]
            level = 1
            name = "foundation"
            crates = ["catch-source", "catch-store"]
            purpose = ""
            [[layer]]
            level = 2
            name = "adapters"
            crates = ["catch-adapter-*"]
            only = ["catch-domain", "catch-source"]
            purpose = ""
            [[layer]]
            level = 3
            name = "core"
            crates = ["catch-engine", "catch-registry"]
            purpose = ""
            [[forbid]]
            from = "catch-engine"
            to = ["catch-adapter-*"]
            reason = "use the traits"
            "#,
        )
        .unwrap()
    }

    fn krate(name: &str, deps: &[&str]) -> WorkspaceCrate {
        WorkspaceCrate { name: name.into(), deps: deps.iter().map(|d| (*d).to_owned()).collect() }
    }

    #[test]
    fn accepts_downward_dependencies() {
        let crates = [krate("catch-adapter-codex", &["catch-source", "catch-domain"]), krate("xtask", &[])];
        assert!(evaluate(&config(), &crates).is_empty());
    }

    #[test]
    fn rejects_names_that_match_no_crate() {
        let crates = ["xtask", "catch-domain", "catch-source", "catch-engine", "catch-registry"]
            .map(|name| krate(name, &[]));
        let violations = stale_names(&config(), &crates);
        assert_eq!(
            violations,
            [
                "layers.toml names catch-store, which matches no workspace crate",
                "layers.toml names catch-adapter-*, which matches no workspace crate",
            ]
        );
    }

    #[test]
    fn rejects_same_layer_upward_and_outside_only() {
        let crates = [
            krate("catch-store", &["catch-source"]),
            krate("catch-domain", &["catch-store"]),
            krate("catch-adapter-codex", &["catch-store"]),
            krate("catch-adapter-claude-code", &["catch-adapter-codex"]),
        ];
        let violations = evaluate(&config(), &crates);
        assert_eq!(violations.len(), 4, "{violations:#?}");
        assert!(
            violations[0].contains("catch-store (L1 foundation) depends on catch-source (L1 foundation)")
        );
        assert!(violations[2].contains("may depend only on catch-domain, catch-source"));
    }

    #[test]
    fn rejects_forbidden_edges_the_layers_would_allow() {
        let crates = [
            krate("catch-engine", &["catch-source", "catch-adapter-codex"]),
            krate("catch-registry", &["catch-adapter-codex"]),
        ];
        let violations = evaluate(&config(), &crates);
        assert_eq!(violations, ["catch-engine depends on catch-adapter-codex: forbidden, use the traits"]);
    }

    #[test]
    fn rejects_unassigned_crates() {
        let violations = evaluate(&config(), &[krate("catch-mystery", &[])]);
        assert_eq!(violations, ["catch-mystery is not assigned to a layer in layers.toml"]);
    }
}
