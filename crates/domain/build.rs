fn main() {
    println!("cargo:rerun-if-env-changed=CATCH_RELEASE_CHANNEL");
    let channel = std::env::var("CATCH_RELEASE_CHANNEL").unwrap_or_else(|_| {
        if std::env::var("PROFILE").as_deref() == Ok("release") { "stable" } else { "dev" }.into()
    });
    assert!(
        matches!(channel.as_str(), "dev" | "nightly" | "stable"),
        "unknown CATCH_RELEASE_CHANNEL: {channel}"
    );
    println!("cargo:rustc-env=CATCH_BUILD_CHANNEL={channel}");
}
