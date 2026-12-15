//! catch-store's other searches (`src/search_candidates.rs`) are measured by tests, never shipped:
//! only dev-dependencies may enable its `retrieval-candidates` feature (docs/testing.md).

use std::collections::BTreeMap;

use serde::Deserialize;

use crate::process;

const STORE: &str = "catch-store";
const FEATURE: &str = "retrieval-candidates";

#[derive(Deserialize)]
struct Metadata {
    packages: Vec<Package>,
}

#[derive(Deserialize)]
struct Package {
    name: String,
    dependencies: Vec<Dependency>,
    features: BTreeMap<String, Vec<String>>,
}

#[derive(Deserialize)]
struct Dependency {
    name: String,
    rename: Option<String>,
    kind: Option<String>,
    features: Vec<String>,
}

pub fn check() -> Result<(), String> {
    // Cargo resolves renames, workspace inheritance and target-specific dependencies for us.
    let json = process::output("cargo", &["metadata", "--locked", "--no-deps", "--format-version", "1"])?;
    evaluate(&serde_json::from_str(&json).map_err(|err| format!("cargo metadata: {err}"))?)
}

fn evaluate(metadata: &Metadata) -> Result<(), String> {
    let mut problems = Vec::new();
    for package in &metadata.packages {
        let stores: Vec<&Dependency> = package.dependencies.iter().filter(|dep| dep.name == STORE).collect();
        for dep in &stores {
            if dep.kind.as_deref() != Some("dev") && dep.features.iter().any(|feature| feature == FEATURE) {
                let kind = dep.kind.as_deref().unwrap_or("normal");
                problems
                    .push(format!("{}: enables {STORE}'s {FEATURE} as a {kind} dependency", package.name));
            }
        }
        // A feature of the package can turn it on in any build that selects that feature.
        let names: Vec<&str> = stores.iter().map(|dep| dep.rename.as_deref().unwrap_or(&dep.name)).collect();
        let enables = |item: &str| match item.split_once('/') {
            Some((dep, feature)) => feature == FEATURE && names.contains(&dep.trim_end_matches('?')),
            None => package.name == STORE && item == FEATURE,
        };
        for (feature, items) in &package.features {
            if items.iter().any(|item| enables(item)) {
                problems
                    .push(format!("{}: its feature `{feature}` enables {STORE}'s {FEATURE}", package.name));
            }
        }
    }
    if problems.is_empty() {
        Ok(())
    } else {
        problems.push(format!(
            "only dev-dependencies may enable {FEATURE}: shipped search stays as it is; see docs/testing.md"
        ));
        Err(problems.join("\n"))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn evaluated(package: &serde_json::Value) -> Result<(), String> {
        let store = json!({"name": STORE, "dependencies": [], "features": {FEATURE: []}});
        evaluate(&serde_json::from_value(json!({"packages": [store, package]})).unwrap())
    }

    #[test]
    fn only_dev_dependencies_enable_candidate_searches() {
        for kind in [None, Some("build"), Some("dev")] {
            let package = json!({"name": "catch-cli", "features": {}, "dependencies": [{
                "name": STORE, "rename": "store", "kind": kind, "target": "cfg(windows)", "features": [FEATURE]
            }]});
            assert_eq!(evaluated(&package).is_ok(), kind == Some("dev"), "{kind:?}");
        }
        for forwarded in [format!("store/{FEATURE}"), format!("store?/{FEATURE}")] {
            let package = json!({"name": "catch-cli", "features": {"default": [forwarded]}, "dependencies": [{
                "name": STORE, "rename": "store", "kind": null, "features": []
            }]});
            assert!(evaluated(&package).unwrap_err().contains("docs/testing.md"));
        }
        let store =
            json!({"name": STORE, "dependencies": [], "features": {"default": [FEATURE], FEATURE: []}});
        assert!(evaluate(&serde_json::from_value(json!({"packages": [store]})).unwrap()).is_err());
    }
}
