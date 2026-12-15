# catch-store

- One writer: every write goes through `Writer`, which holds the OS lock. Never open the database
  files writable anywhere else. Enforced by the `writer.lock` test and cargo-deny (`rusqlite` only
  here).
- Migrations are append-only SQL files in `migrations/<database>/<timestamp>_<name>.sql`; never edit
  or delete one that reached `main`, and name new ones after the latest. Enforced by
  `cargo xtask check --base` (migrations).
- `archive.db` is the authority and holds data no agent file has any more: replace or delete only
  per file version, inside one transaction. `index.db` rebuilds session data from the archive alone; the local document body cache rebuilds
  from readable artifact files (ADR-0001 §3).
- Callers get typed methods; table names and SQL stay in this crate.
- Put migration replay tests that exercise the public writer API in independent files under
  `tests/`. To prepare an older schema in a temporary profile, close the writer before opening
  the index directly.
