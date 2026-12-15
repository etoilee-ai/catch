# Agent adapters

- An adapter depends only on `catch-domain` and `catch-source` (layers.toml) and never on another
  adapter. Adding an agent touches its own directory, its fixtures and one line in
  `crates/registry`.
- An agent's id and facts (config-directory variable, session folders, CLI, setup pages, chat
  launch) live in its adapter: declare `pub const AGENT_ID` and fill `SourceAdapter::setup`.
  Product code reads them from the adapters; only the adapters, the registry, fixtures, tests and
  the files listed with a reason in `xtask/src/agent_ids.rs` (such as `scripts/bundle-agents.ts`)
  name an agent (`cargo xtask check --only agent-ids`,
  [agent facts](../../docs/ARCHITECTURE.md#agent-facts)).
- Tool results, injected context, command output and other agents' messages are not the user's
  words: they never become `Event::Prompt`. Sub-agent files are `FileRole::Sidechain`.
- The archive keeps what the product needs (ADR-0001 §4). Unknown record types and fields are kept
  with their structure; raise `STRIP_VERSION` when the reduction changes, and keep parsing every
  earlier version.
- Raise `PARSE_VERSION` when the parser makes something else of a record already archived; the
  engine then parses that agent's archive again, including files the agent deleted, instead of a
  hand-written index migration guessing which files changed. `cargo xtask check --base` fails when
  a fixture snapshot's parsed record (events, session, time, working directory, branch, agent
  version) changes for an unchanged archived record without it.
- Every supported agent version has sanitized fixtures in `fixtures/<agent>/<version>/` with a
  snapshot test; add them with the `session-fixture` skill.
