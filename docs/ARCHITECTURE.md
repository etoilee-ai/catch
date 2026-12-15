# Architecture

Catch reads the session files that coding agents (Claude Code, Codex, more later) leave on the user's
machine, keeps an archive of them, indexes them, and shows them grouped by project in a desktop app.
It never writes to an agent's files or to the user's projects itself; a conversation the user starts
in Catch runs in the user's own agent ([ADR-0006](adr/0006-native-chat.md)). Product requirements:
[product overview](../README.md). Decisions and their reasons: [docs/adr/](adr/).

## Bird's eye view

```
agent session files ──Reader──▶ raw records ──▶ archive.db ──Parser──▶ events ──▶ index.db ──▶ UI / CLI
   (read only)        (per agent)  (whitelisted)  (authoritative)  (per agent)            (rebuildable)
```

Each profile has a single database writer lock. The desktop writer, `catch sync` and the
scheduled macOS collector share it. The collector skips a busy profile. The desktop can
open its window while it waits for the writer (ADR-0017).

The foreground engine also maintains a local Markdown export from indexed conversations.
The library manifest records membership and the generation preference. The reader displays
the registered files from disk, including user annotations ([ADR-0018](adr/0018-markdown-library.md)).

Ordinary conversation history uses `SourceParser::history_record` to return source-session identity,
time and list entries together. `HistoryItem<()>` carries optional detail presence, byte counts and
bounded previews; validated image bodies and ordinary tool text are not copied into list details.
An explicit detail read uses `HistoryItem<String>` after the query verifies its source locator.
Structured JSON fallback previews still serialize their representation. Archives keep retained inline
content because no original locator is available. Adapters can decode a record once for this ephemeral projection;
indexing still uses `parse`, and child history retains its separate source-identity checks.
The query verifies the returned session identity before adding any items to the conversation.

## Code map

- `apps/website` (`@catch/website`) — independent bilingual static marketing site, with no engine,
  IPC, local session, or account access. It links to the existing installer releases.
- `apps/dev-server` (`catch-dev-server`) — development-only loopback transport for browser flows,
  sharing engine reads, writes and chat over isolated fixture stores; never shipped (ADR-0013).
- `crates/fixture` (`catch-fixture`) — development-only parsed fixture loader for tests and the
  dev server, including placeholder archive rows and directory observations; never a release dependency.

- `crates/domain` — plain types every layer shares: agents (string ids), sessions, prompts, cursors,
  events, and the update `shutdown` admission the writer and native chat each hold. No IO.
- `crates/source` — the `SourceReader` and `SourceParser` traits and the helpers adapters share
  (incremental JSONL reading, fingerprints, zstd, structure-preserving truncation), where an
  agent's own CLI is installed (`cli`), and the descriptors through which an adapter states its
  agent's facts (`AgentSetup`, `acp::AcpLaunch`; see [agent facts](#agent-facts)).
  CLI discovery and provider metadata come from the external `agent-cli-maintenance` crate.
- `crates/store` — the only code that knows SQLite: archive, index, settings, migrations, the writer
  lock, full-text search. Callers use typed methods and never see tables.
- `crates/redact` — secret detection and masking, pure functions.
- `crates/adapters/<agent>` (`catch-adapter-<agent>`) — one adapter per agent: discovers its files,
  whitelists records for the archive, parses records into events, and reads external conversation
  names through `SourceReader::session_titles` (ADR-0001 §13). Adapters know nothing of each
  other or of storage.
- `crates/registry` (`catch-registry`) — the one list of all adapters, each behind a cargo
  feature.
- `crates/query` (`catch-query`) — synchronous projections over a store reader, including recorded
  history, entry detail, the attention list, search, artifacts and project overviews (ADR-0012).
- `crates/engine` — use cases: backfill, sync, project grouping, protected-folder policy,
  copy context and resume commands. Depends on the source traits and on the store; it is
  synchronous. Beside them:
  - `writer` — the background writer an app runs: one thread that holds the writer lock, syncs at
    start, on file changes, on retry and every interval, and writes the user's changes, each
    through the engine's fence; a sync gives way to those changes and to closing between files
    (ADR-0001 §8, §10). A timer beside it counts how long the current step has run, leaving out
    sleep, and reports one that runs two minutes as stuck.
  - `reads` — UI read use cases shared by the desktop and the development server. A request
    captures sync state before it enters a worker queue. The writer selects the profile.
  - `markdown_library` — generates, moves and browses the local conversation library. The
    desktop creates it by default. CLI sync maintains an existing library and the scheduled
    collector skips it.
  - `backup` — the daily copies of `archive.db` and `settings.db`
    ([ADR-0008](adr/0008-backups-of-the-authoritative-databases.md)).
  - `recovery` — repairs a damaged index and fences the writer when an authoritative database is
    damaged, so no later sync or backup writes over it.
  - `quarantine` — sets aside a source file its adapter failed or panicked on, so one bad file
    does not stop the sync; storage errors still do.
  - `breadcrumb` — notes in the data directory which file version a read or a document's text
    extraction is working on, so a launch after a crash that unwinding cannot catch counts a
    strike against it; the second sets it aside (`crashed`) until the user retries or it changes,
    which for a source file means a rewrite: appending leaves in place what the read went over.
  - `instance` — one desktop app per profile (an app lock and a loopback port).
  - `runtime_log` — the local diagnostics log of fixed event codes; its errors are also queued for
    telemetry ([ADR-0009](adr/0009-anonymous-diagnostics-and-usage-statistics.md)).
- `crates/chat` (`catch-chat`) — native chat ([ADR-0006](adr/0006-native-chat.md)): each
  conversation the user runs is an ACP connection to the agent's adapter, on its own thread with a
  Tokio runtime; handoffs between agents; a listed file's git history. It sits beside the engine
  and neither depends on the other: the desktop app records chat turns with the engine's writer and
  reveals the files chat checked through the engine.
- `apps/desktop` — the Tauri shell (`src-tauri`, kept thin) and the React UI (`ui`); see
  [ADR-0002](adr/0002-desktop-shell-and-ipc.md).
- `packages/bindings` — TypeScript for the shell's commands and events, generated by
  `cargo xtask gen`.
- `apps/cli` — the `catch` command.
- `apps/cli-maintenance` — the JSON CLI that applies Catch adapter settings to the shared maintenance core.
- `crates/core-tests` — integration tests that compose the engine and the real source adapters.
- `xtask` — `cargo xtask check` runs every repository rule; `cargo xtask gen` regenerates docs;
  `cargo xtask corpus` and `cargo xtask scale` measure `catch sync` on synthetic sessions
  ([testing](testing.md#sync-at-scale)).
- `fixtures/<agent>/<version>/` — sanitized real session files, test-only, never shipped.
- `fixtures/retrieval-eval/` — the [synthetic pilot](../fixtures/retrieval-eval/README.md), scoring method
  and [aggregate results](../fixtures/retrieval-eval/summary.md).

## Layers

A crate depends only on crates in lower layers; crates in one layer do not depend on each other.
`layers.toml` is the source of truth and `cargo xtask check` enforces it. The table is generated:

<!-- generated:layers:start (cargo xtask gen) -->
| Layer | Crates | May depend on | Purpose |
|---|---|---|---|
| L0 domain | `catch-domain` | nothing | Plain types shared by every layer. No IO. |
| L1 foundation | `catch-source`, `catch-store`, `catch-redact`, `catch-telemetry` | layers below L1 | Source reading/parsing traits and helpers; SQLite storage; secret redaction; anonymous telemetry. |
| L2 adapters | `catch-adapter-*` | `catch-domain`, `catch-source` | One adapter per agent. Adapters never depend on each other or on storage. |
| L3 read models | `catch-query` | `catch-domain`, `catch-source`, `catch-store` | Synchronous read models shared by the engine and native chat. |
| L3 development fixtures | `catch-fixture` | `catch-domain`, `catch-store` | Parsed-conversation fixture loading for development tools and contract tests. |
| L4 core | `catch-engine`, `catch-chat`, `catch-registry` | layers below L4 | Use cases over the source traits and the store; native chat over ACP; the one list of all adapters. |
| L5 apps | `catch-desktop`, `catch-cli`, `catch-maintain`, `catch-core-tests`, `catch-dev-server` | layers below L5 | Composition for applications and integration tests: connect the registry's adapters to the core. |

Forbidden although the layers allow it: `catch-engine` → `catch-adapter-*` (the engine works through the source traits; adapters reach it only through the registry).

Outside the layers (tooling): `xtask`.
<!-- generated:layers:end -->

## Dependencies

Dependencies with architectural weight are confined to the crates listed in
`deny.toml` (`cargo-deny` bans with `wrappers`): `rusqlite` in `catch-store`, `tauri` and its
plugins in `catch-desktop`, `notify` in `catch-engine` and `clap` in `catch-cli`.
`catch-telemetry` and `catch-chat` use `ureq` with native TLS for telemetry (ADR-0009) and
explicit CLI release checks (ADR-0006), respectively. Only `catch-engine` and `catch-chat` call
`catch-redact`. Tauri and its updater use `reqwest`. The content security policy limits the UI to the
shell's IPC (`apps/desktop/src-tauri/tests/content_security.rs`). Native chat owns the ACP SDK. Native chat and
CLI maintenance use Tokio and process-wrap to manage their child processes. The engine, store and
adapters stay synchronous (ADR-0001 §2, ADR-0006). Libraries return `thiserror` errors; only apps use `anyhow`. Logging
uses `tracing`.

## Apps

Apps compose: they take the registry's adapters, hand them to the engine and present results. The
desktop app starts the engine's background writer (`catch_engine::writer`), tells it how saved source
directories become the registry's adapters, and turns what changed into the UI's `DataChanged`;
`catch sync` runs one sync on the engine and the same backup after it. The desktop app also owns
native chat (`catch_chat::Chats`) and connects it to the engine: each turn's start and end goes to the
writer for 要处理, and on quit or update both the writer and chat close their admission. Tauri commands
forward to the engine or to native chat and do no IO themselves; `catch-desktop` turns on clippy's `disallowed_methods`/`disallowed_types`
(listed in `clippy.toml`) at its crate root, which also keeps threads and queues of its own out of it.
The desktop app and the CLI are separate programs over the same crates. The app bundles the pinned
ACP adapters and the JavaScript runtime they need (`scripts/bundle-agents.ts`, `resources/agents/`),
and the CLI built for its channel, target and profile, under the channel's command name
(`scripts/bundle-cli.ts`, `resources/bin/`; stable carries none yet, ADR-0015). On the user's request
in 设置 → 会话复用, `catch-engine`'s `agent_skill` installs a Skill pointing to the Markdown library.
Startup and library moves refresh managed copies (ADR-0015 §6). The separate, currently hidden
`terminal_command` integration puts the CLI on `PATH`, as a link in `/usr/local/bin` on macOS and as the CLI's
folder in the user's `Path` on Windows, and removes only the link or entry it recorded (ADR-0015 §3);
the shell picks the placement for its system, and the dev server a `usr/local/bin` in its own home.

## Desktop UI

`apps/desktop/ui` is layered app → features → widgets → shared → lib; features never import each
other, `src/widgets` holds the components and hooks several pages use that read through the API,
`src/shared` only presents what it is given, and only `src/api` talks to the shell (through the
generated bindings). Vite selects the `Api` implementation at build time. The desktop uses Tauri.
Browser flows and design screens use `--mode engine` with `catch-dev-server` and native stand-ins
(ADR-0013). Vitest supplies fixed answers through `tests/support`.

The shell emits `DataChanged` naming what changed (ADR-0002 §2). The UI reloads affected
queries through commands (`src/queries/changes.ts`). Every TanStack Query key
is built in `src/queries` (`tests/query-keys.test.ts`), with the options of each query that only
calls the `Api`; app, features and widgets use it, and it reads only through `src/api`
(dependency-cruiser).

## User-facing text

The UI words everything it shows, in Chinese and English, from `defineMessages` tables. When the core
decides why something failed or was refused, it sends a code with the facts the sentence needs
(`SyncFailure`, `Unread`, `WriteRefusal`, `ShutdownError` in `catch-domain`; the desktop's
`CommandError`), and the UI's `src/api/errors.ts` words it; only the failing system's own technical
text, such as an OS or SQLite error, travels as text. `cargo xtask check` (`cjk-literals`) rejects a
Rust string literal outside tests that holds Chinese, Japanese or Korean text. Its allow-list, in
`xtask/src/cjk_literals.rs`, names the files whose text is in the user's language by design: the
context Catch copies for another agent (`catch-engine`'s `context.rs`) and the CLI's localised
terminal output.

## Invariants

- Agent files and user projects are read only. Catch never writes, locks or deletes them. Indexing
  never runs `git` (it reads `.git` files directly); only an explicit history request runs `git log`
  for one file, with hooks, external diff, optional locks and the user's configuration turned off
  ([ADR-0006](adr/0006-native-chat.md#read-only-git-history)).
- `archive.db` is the authority. `index.db` can be deleted at any time and is rebuilt by parsing the
  archive again. `settings.db` holds what the user decided (merges, renames, exclusions) and how the
  turns Catch ran started and ended (ADR-0007).
- `archive.db` and `settings.db` are copied daily into `backups/`. Only when the user chooses to, an
  archive with unreadable blocks is repaired from them block by block, and a database SQLite cannot
  read goes back to the newest copy ([ADR-0008](adr/0008-backups-of-the-authoritative-databases.md)).
- At most one process holds each profile's writer lock (an OS file lock, released on exit).
- A program refuses to open a database written by a newer schema than it knows.
- Session content stays on the machine by default. Catch calls no model itself; only a prompt the
  user sends in native chat starts model work, through the selected agent's own login,
  permissions and billing ([ADR-0006](adr/0006-native-chat.md)).
- What Catch sends about its own use is limited to the catalog in [TELEMETRY.md](TELEMETRY.md),
  sent from Rust straight to PostHog ([ADR-0009](adr/0009-anonymous-diagnostics-and-usage-statistics.md)).

## Agent facts

Everything Catch knows about one agent lives in its adapter: its id, name and session files, and
in `SourceAdapter::setup` the variable that moves its configuration directory and its default in
the home, the folders there that hold sessions and the user's own skills, its project instructions and configuration markers, its CLI and the variable that overrides where it is, its official install and
sign-in pages, and how native chat starts it (`acp::AcpLaunch`: the bundled ACP adapter, the
variables it needs, the oldest CLI it was verified with, official package identities for explicit CLI
updates, and how it reports a conversation open elsewhere). The registry decides which adapters a build includes. Resume, chat and the saved source
directories read these facts from the adapters they are given, so chat offers only agents the build
includes, and the UI takes them from `listAgents` and `chatCapabilities`. The UI may still key
presentation by an agent id it was given, as the theme does with `[data-agent]` colours, which fall
back to a neutral colour for an agent the theme does not know.

The `agent-ids` check reads each adapter's `AGENT_ID` and scans production Rust, TypeScript,
SQL, JSON and CSS outside `crates/adapters`, `crates/registry` and `fixtures`. Tests may name
agents. The exceptions in `xtask/src/agent_ids.rs` include packaging, released migrations,
the design's existing agent colours and the design sample's data.

## File length

Source files (`.rs`, `.ts`, `.tsx`, `.css`) stay under 500 lines. `xtask/line-limit-exceptions.toml`
lists longer files with their current length; entries only shrink.

A file can meet that limit by squeezing, so each function is also held to a limit of its own. Rust
functions stay within a cognitive complexity of 25 (clippy `cognitive_complexity`, threshold in
`clippy.toml`); their length is not checked, since clippy needs a full build and its finding arrived
only after the work was done. TypeScript functions outside tests stay within 150 lines, blank lines
and comments not counted (oxlint `max-lines-per-function`, run by `scripts/function-size/check.ts`
in `pnpm lint`). `scripts/function-size/exceptions.json` lists the longer functions by name at their
current length; an entry only shrinks, and goes when its function is split. Every other function, in
those files too, keeps the 150-line limit. The same check names functions of 136 to 150 lines in
files the change touches, so they are split before they cross the limit.

The file and TypeScript function limits take about a second together once the worktree has built
xtask (`pnpm check:size`, `scripts/check-size.ts`). `.githooks/pre-commit` and `pre-merge-commit`
run them before every commit and merge, including the commit that concludes a conflicted merge, where
two sides that each fit can join into one that does not; a rebase runs no hook. They check the
working tree, not only what is staged. `pnpm install` sets `core.hooksPath` for the clone and all
its worktrees.

## Scheduled macOS collection

[ADR-0017](adr/0017-scheduled-macos-archiving.md) adds a per-user, per-channel LaunchAgent
for a bundled private `catch-background-sync` binary. `catch-engine::background_archive` owns
desired-state persistence and registration; the shell only forwards settings and bundle paths.
The helper tries the existing database writer lock once, archives/indexes guarded source records,
backs up and exits. It never owns the desktop instance lock. Project/document filesystem work
waits for the desktop, and `catch-source::files` enforces descriptor-relative no-follow reads.
The lifecycle preference lives beside the databases so disabling works while the helper writes.
The signed macOS permission and launchd acceptance checklist remains pending.
