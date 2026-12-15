fn main() {
    println!("cargo:rerun-if-env-changed=TAURI_CONFIG");
    let mut config: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string("tauri.conf.json").expect("read Tauri config"))
            .expect("parse Tauri config");
    if let Ok(extra) = std::env::var("TAURI_CONFIG") {
        let extra: serde_json::Value = serde_json::from_str(&extra).expect("parse merged Tauri config");
        for field in ["identifier", "productName"] {
            if let Some(value) = extra.get(field) {
                config[field] = value.clone();
            }
        }
    }
    let channel = catch_domain::BuildChannel::current();
    assert_eq!(
        config["identifier"].as_str(),
        Some(channel.identifier()),
        "bundle and data channels must match; use pnpm tauri build with CATCH_RELEASE_CHANNEL"
    );
    assert_eq!(
        config["productName"].as_str(),
        Some(channel.product_name()),
        "channel packages must have different names so they can be installed together"
    );
    // tauri-build links its application manifest into the app's executable only. The test
    // binaries load the same Common Controls v6 functions and fail to start on Windows without
    // it, so one manifest is linked into every target instead.
    let windows = tauri_build::WindowsAttributes::new_without_app_manifest();
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows)).expect("tauri-build");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        link_app_manifest_everywhere();
    }
}

fn link_app_manifest_everywhere() {
    let manifest = std::path::absolute("windows/app.manifest").expect("manifest path");
    println!("cargo:rerun-if-changed={}", manifest.display());
    let out = std::path::PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"));
    let rc = out.join("app-manifest.rc");
    // The path is written as UTF-8, which rc.exe reads only when told to: by default it uses the
    // system's ANSI code page, and a checkout under a non-ASCII user name would not be found.
    // 1 is CREATEPROCESS_MANIFEST_RESOURCE_ID and 24 is RT_MANIFEST.
    let path = manifest.display().to_string().replace('\\', "\\\\");
    std::fs::write(&rc, format!("#pragma code_page(65001)\n1 24 \"{path}\"\n"))
        .expect("write manifest resource");
    embed_resource::compile_for_everything(&rc, embed_resource::NONE)
        .manifest_required()
        .expect("link manifest");
}
