---
name: add-agent-source
description: Support a new coding agent as a source — finding real session samples, the adapter crate (discovery, archive reduction, parser), its fixtures and snapshots, and the one line in the registry — without breaking the layers. Use when adding an agent, and as the checklist when an agent changes its session format.
---

# Adding an agent source

An adapter teaches Catch one agent's session files. It depends only on `catch-domain` and
`catch-source` (`crates/adapters/AGENTS.md`); everything else reaches it through `crates/registry`.
`crates/adapters/claude-code` and `crates/adapters/codex` are the two references.

1. **Real samples first.** Read where the agent writes sessions and in which format from its own
   source or documentation, then get real session files: your own, or recordings another project
   publishes under a license that allows copying (no license means no). Note each sample's agent
   version and what it shows. Never write a record by hand to stand for one the agent writes;
   hand-made records belong only in unit tests of a single rule.
2. **The crate.** `crates/adapters/<agent>`, named `catch-adapter-<agent>`, a workspace member with
   a workspace dependency entry, matched by `catch-adapter-*` in `layers.toml`. It exports
   `adapter(&HostEnv) -> SourceAdapter`:
   - `discover`: the agent's files under its home directory, honouring the environment variable
     the agent itself reads to move that directory, on macOS and Windows. A directory that cannot
     be read, or a file Catch cannot read yet, goes into `failures` rather than being skipped.
     Give each file its role: a sub-agent's or other side thread's file is `FileRole::Sidechain`.
     Mark `archived` a file the agent keeps with conversations the user archived.
   - `moved_from`: when the agent moves a file (as Codex does on archiving), where it was before,
     so the archive follows the file instead of reading it as a new one (ADR-0001 §6).
   - `open`: `open_appended` from `catch-source` with the archive reduction, so the engine takes
     one record at a time and never holds a large file whole.
   - `watch_roots`: the directories the agent writes into, even before they exist.
   - `setup` (`AgentSetup`): the config-directory variable (the one `discover` honours), the
     session folders, the CLI (`AgentCli`), the install and sign-in pages, and `chat: None`. Declare
     `pub const AGENT_ID`. Product code reads the id and these facts from the adapter; only the
     adapter, the registry, fixtures, tests and the files listed with a reason in
     `xtask/src/agent_ids.rs` name the agent (`cargo xtask check --only agent-ids`). Native chat
     gets a pull request of its own that fills `acp::AcpLaunch` and adds the agent's pinned ACP
     adapter to `scripts/bundle-agents.ts`, one of those listed files.
3. **The archive reduction** (`archive.rs`, ADR-0001 §4): per known record type, keep the user's
   words and the agent's replies verbatim, tool names, commands, paths and how files were written,
   identifiers and timestamps; replace instructions, injected context, reasoning, tool output and
   file contents with `stripped` markers; keep unknown types and fields with `cap_strings`. Start
   `STRIP_VERSION` at 1 and raise it whenever the reduction changes.
4. **The parser** (`parse.rs`): one archived record in, a `ParsedRecord` out — session id, time,
   working directory, branch, agent version and `Event`s. Only what the user typed becomes a
   `Prompt`; injected text, tool results and other agents' messages never do. A file write counts
   only when the agent reported it done, so a failed edit counts for nothing. Unknown record types
   become `Event::Unknown` so source health reports them (FR-08). When the agent writes the same
   text twice (a model copy and a UI copy), read one of them so nothing counts twice. Declare
   `pub const PARSE_VERSION: u32 = 1;` in `lib.rs` and return it from `parse_version`; raise it
   whenever the parser makes something else of an already archived record.
5. **Fixtures**: add each sample with the `session-fixture` skill under
   `fixtures/<agent>/<version>/`, laid out like the agent's own directory, with a `README.md`
   saying where each record came from and, for someone else's recording, its pinned URL, its
   license and the license text.
6. **Snapshots**: `tests/fixtures.rs` runs the adapter over every fixture version and snapshots
   what the archive keeps and the events; add assertions for the prompts and the files written.
   `INSTA_UPDATE=always cargo nextest run -p catch-adapter-<agent>`, then read the snapshot diff.
7. **Register** the adapter: one optional dependency, one feature (on by default) and one line in
   `crates/registry`. Run `cargo xtask gen`, then `cargo xtask check --base origin/main`.
8. **Resuming** (FR-17, FR-24) is the adapter's `resume` command; set it only after confirming the
   agent's command and arguments, in a pull request of its own (ADR-0003).
