//! macOS shows a usage description when Catch first reads in a folder it protects (ADR-0011). It
//! is the only place the system's question says why, and a missing one can leave the question
//! out altogether, so every key Catch may need is declared, and each language that has its own
//! wording words every key.

use serde_json::Value;

/// The protected places a project can be in: the folders in the home directory, iCloud Drive and
/// other disks.
const KEYS: [&str; 6] = [
    "NSDesktopFolderUsageDescription",
    "NSDocumentsFolderUsageDescription",
    "NSDownloadsFolderUsageDescription",
    "NSFileProviderDomainUsageDescription",
    "NSRemovableVolumesUsageDescription",
    "NSNetworkVolumesUsageDescription",
];

#[test]
fn every_protected_place_has_a_reason_in_each_language() {
    let plist = include_str!("../Info.plist");
    let chinese = include_str!("../macos/zh-Hans.lproj/InfoPlist.strings");
    for key in KEYS {
        assert!(plist.contains(&format!("<key>{key}</key>")), "Info.plist declares {key}");
        assert!(chinese.contains(&format!("\"{key}\" = ")), "the Chinese strings word {key}");
    }
    let config: Value = serde_json::from_str(include_str!("../tauri.macos.conf.json")).unwrap();
    assert_eq!(
        config["bundle"]["macOS"]["files"]["Resources/zh-Hans.lproj/InfoPlist.strings"],
        "./macos/zh-Hans.lproj/InfoPlist.strings",
        "the bundle carries the Chinese strings"
    );
}
