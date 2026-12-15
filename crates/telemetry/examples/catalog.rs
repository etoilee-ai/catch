//! Writes the usage events table for docs/TELEMETRY.md to the given path; `cargo xtask gen` runs it.

fn main() {
    let path = std::env::args().nth(1).expect("usage: catalog <path>");
    std::fs::write(&path, catch_telemetry::catalog()).expect("the catalog could not be written");
}
