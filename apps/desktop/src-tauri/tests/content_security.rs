//! What Catch sends about its own use goes from Rust straight to PostHog, never from the UI
//! (ADR-0009), and session content never leaves the machine. The page's content security policy is
//! what holds that for the UI: whatever its code does, it may load and send nothing beyond the app
//! and the shell's IPC.

use serde_json::Value;

/// Where the page may connect: the IPC scheme and its fallback origin on Windows and Linux.
const IPC_ONLY: [&str; 2] = ["ipc:", "http://ipc.localhost"];

/// Every source any directive may name. A remote origin in any fetch directive (an image URL,
/// a font, a frame) could carry data out as well as `connect-src` could.
const LOCAL_SOURCES: [&str; 6] =
    ["'self'", "'none'", "'unsafe-inline'", "data:", "ipc:", "http://ipc.localhost"];

fn csp(config: &str) -> Option<String> {
    let config: Value = serde_json::from_str(config).expect("the configuration is JSON");
    config["app"]["security"]["csp"].as_str().map(str::to_owned)
}

fn directives(csp: &str) -> Vec<(&str, Vec<&str>)> {
    csp.split(';')
        .map(str::split_whitespace)
        .filter_map(|mut words| Some((words.next()?, words.collect())))
        .collect()
}

fn sources<'a>(csp: &'a str, directive: &str) -> Vec<&'a str> {
    directives(csp)
        .into_iter()
        .find_map(|(name, sources)| (name == directive).then_some(sources))
        .unwrap_or_else(|| panic!("the policy sets {directive}: {csp}"))
}

#[test]
fn the_page_reaches_only_the_app_and_the_shell() {
    let main =
        csp(include_str!("../tauri.conf.json")).expect("tauri.conf.json sets a content security policy");
    let platforms =
        [csp(include_str!("../tauri.macos.conf.json")), csp(include_str!("../tauri.windows.conf.json"))];
    for policy in std::iter::once(&main).chain(platforms.iter().flatten()) {
        assert_eq!(
            sources(policy, "connect-src"),
            IPC_ONLY,
            "the UI must not reach the network: telemetry and every request go through Rust (ADR-0009)"
        );
        assert_eq!(
            sources(policy, "default-src"),
            ["'self'"],
            "directives left out fall back to default-src"
        );
        // form-action does not fall back to default-src; the UI handles its forms in script.
        assert_eq!(sources(policy, "form-action"), ["'none'"], "a form must not submit anywhere");
        for (directive, sources) in directives(policy) {
            for source in sources {
                assert!(
                    LOCAL_SOURCES.contains(&source),
                    "{directive} allows {source}: the page may load only from the app (ADR-0009)"
                );
            }
        }
    }
}
