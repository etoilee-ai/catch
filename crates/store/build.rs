//! Embeds `migrations/<database>/<timestamp>_<name>.sql` in name order.

use std::fmt::Write as _;
use std::path::Path;

fn main() {
    println!("cargo:rerun-if-changed=migrations");
    // Cargo can reuse this executable across worktrees sharing a target directory. Read the
    // invoking package's directory at runtime so its migrations, including new ones, are embedded.
    let manifest_dir = std::env::var_os("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR");
    let root = Path::new(&manifest_dir).join("migrations");
    let mut out = String::from("pub(crate) const MIGRATIONS: &[Migration] = &[\n");
    for (db, variant) in [("archive", "Archive"), ("index", "Index"), ("settings", "Settings")] {
        let mut names: Vec<String> = std::fs::read_dir(root.join(db))
            .expect("migrations directory")
            .map(|entry| entry.expect("migration entry").file_name().into_string().expect("UTF-8 name"))
            .filter(|name| name.ends_with(".sql"))
            .collect();
        names.sort();
        for name in names {
            let path = root.join(db).join(&name);
            let id = name.trim_end_matches(".sql");
            writeln!(
                out,
                "    Migration {{ db: Db::{variant}, id: {id:?}, sql: include_str!({:?}) }},",
                path.to_str().expect("UTF-8 path")
            )
            .expect("write to string");
        }
    }
    out.push_str("];\n");
    let dest = Path::new(&std::env::var("OUT_DIR").expect("OUT_DIR")).join("migrations.rs");
    std::fs::write(dest, out).expect("write migrations.rs");
}
