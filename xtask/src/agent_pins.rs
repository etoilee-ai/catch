//! Dependency changes require an explicit compatibility review, including the SDK's schema crate.
use std::path::Path;

use serde_json::Value;

const CONTRACT: &str = "scripts/agent-format/contract.json";
const REVIEW: &str = "review docs/agent-format-drift.md (protocol initialization, replay, permissions, \
                     CLI minimum version and format recordings), then update the compatibility pins";

pub fn check(root: &Path) -> Result<(), String> {
    check_contract(root, &json(&root.join(CONTRACT))?)
}

fn json(path: &Path) -> Result<Value, String> {
    let text = std::fs::read_to_string(path).map_err(|error| error.to_string())?;
    serde_json::from_str(&text).map_err(|error| error.to_string())
}

fn toml(path: &Path) -> Result<toml::Value, String> {
    let text = std::fs::read_to_string(path).map_err(|error| error.to_string())?;
    toml::from_str(&text).map_err(|error| error.to_string())
}

fn check_contract(root: &Path, contract: &Value) -> Result<(), String> {
    let lock = toml(&root.join("Cargo.lock"))?;
    let expected = contract["pins"]["cargo"].as_object().ok_or("missing cargo compatibility pins")?;
    let packages =
        lock.get("package").and_then(toml::Value::as_array).ok_or("missing Cargo.lock packages")?;
    for (name, version) in expected {
        let versions: Vec<_> = packages
            .iter()
            .filter(|package| package.get("name").and_then(toml::Value::as_str) == Some(name))
            .filter_map(|package| package.get("version").and_then(toml::Value::as_str))
            .collect();
        let expected = version.as_str().ok_or("a cargo pin is not a version string")?;
        if versions != [expected] {
            return Err(format!("{name}: expected {expected}, found {versions:?}; {REVIEW}"));
        }
    }
    let chat = toml(&root.join("crates/chat/Cargo.toml"))?;
    let version = contract["pins"]["cargo"]["agent-client-protocol"].as_str().ok_or("missing SDK pin")?;
    let sdk = chat.get("dependencies").and_then(|dependencies| dependencies.get("agent-client-protocol"));
    let requirement =
        sdk.and_then(|sdk| sdk.as_str().or_else(|| sdk.get("version").and_then(toml::Value::as_str)));
    if requirement != Some(&format!("={version}")) {
        return Err(format!("pin agent-client-protocol to ={version} in crates/chat/Cargo.toml; {REVIEW}"));
    }
    for (bundle, expected) in contract["pins"]["bundles"].as_object().ok_or("missing bundle pins")? {
        let release = json(&root.join(format!("scripts/{bundle}-release.json")))?;
        require_version(bundle, expected, &release["version"])?;
    }
    let package = json(&root.join("package.json"))?;
    for (name, expected) in contract["pins"]["reference"].as_object().ok_or("missing reference SDK pins")? {
        require_version(name, expected, &package["devDependencies"][name])?;
    }
    Ok(())
}

fn require_version(name: &str, expected: &Value, actual: &Value) -> Result<(), String> {
    if expected.as_str().is_none() || actual != expected {
        return Err(format!("{name}: expected {expected}, found {actual}; {REVIEW}"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sdk_schema_and_adapter_updates_require_an_intentional_compatibility_review() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let contract = json(&root.join(CONTRACT)).unwrap();
        assert!(check_contract(root, &contract).is_ok());
        for (section, name) in [
            ("cargo", "agent-client-protocol"),
            ("cargo", "agent-client-protocol-schema"),
            ("bundles", "codex"),
            ("bundles", "claude"),
            ("bundles", "node"),
            ("reference", "@anthropic-ai/claude-agent-sdk"),
        ] {
            let mut mismatched = contract.clone();
            mismatched["pins"][section][name] = Value::from("unreviewed-version");
            let error = check_contract(root, &mismatched).unwrap_err();
            assert!(error.contains(name) && error.contains("unreviewed-version"));
            assert!(error.contains("docs/agent-format-drift.md") && error.contains("permissions"));
        }
    }
}
