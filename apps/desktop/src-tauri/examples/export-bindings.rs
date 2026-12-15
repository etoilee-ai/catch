//! Writes the UI's TypeScript bindings for `cargo xtask gen` and `cargo xtask check`.
//! Cargo examples keep this development tool outside the binaries Tauri bundles.

fn main() -> std::process::ExitCode {
    let Some(path) = std::env::args_os().nth(1) else {
        eprintln!("usage: export-bindings <path>");
        return std::process::ExitCode::FAILURE;
    };
    match catch_desktop::export_bindings(std::path::Path::new(&path)) {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("export-bindings: {err}");
            std::process::ExitCode::FAILURE
        }
    }
}
