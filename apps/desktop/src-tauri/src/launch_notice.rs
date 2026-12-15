//! A duplicate launch stays readable after the development server's cleanup output.

pub(crate) fn show(forwarded: bool) {
    let deferred = cfg!(debug_assertions) && std::env::var("CATCH_DEV_LAUNCH_NOTICE").as_deref() == Ok("1");
    if deferred {
        eprintln!("[catch:launch-notice:start]");
    }
    anstream::eprintln!("\n  │ \x1b[1;31mCatch is already running\x1b[0m\n  │");
    eprintln!("  │ This launch exits normally.");
    if forwarded {
        eprintln!("  │ Asked the running Catch to bring its window forward.");
    } else {
        eprintln!("  │ Could not ask the running Catch to come forward.");
        eprintln!("  │ Switch to its window; if it does not respond, quit it and try again.");
    }
    #[cfg(debug_assertions)]
    anstream::eprintln!(
        "  │\n  │ \x1b[1mNEXT STEP\x1b[0m\n  │ Quit Catch, then run \x1b[1;36mpnpm dev\x1b[0m again.\n  │\n  │ \x1b[2mVite's SIGTERM is development-server cleanup.\x1b[0m"
    );
    eprintln!();
    if deferred {
        eprintln!("[catch:launch-notice:end]");
    }
}
