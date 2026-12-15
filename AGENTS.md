# Catch v1: rules for agents and people

Catch is a macOS and Windows desktop app that gathers the local Claude Code and Codex sessions of a
user by project, finds the files agents wrote, and resumes a session in its agent. See the
[product overview](README.md) and [ADR-0001](docs/adr/0001-core-architecture-and-storage.md).

## Map

- `crates/` Rust core in layers; `apps/` desktop (Tauri + React), CLI and development server; `xtask/` repository checks;
  `fixtures/` sanitized session samples. Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
- `docs/adr/` one file per decision. Read ADR-0001 before touching sources, storage or grouping.
- `.agents/skills/<name>/SKILL.md` workflows (`.claude/skills` links here): `pr` for every change,
  `add-agent-source` to support a new agent, `session-fixture` to add agent session samples,
  `add-ipc-command` for desktop commands, `match-design` for any change to what the UI shows.
- `docs/design/v1/` the v1 design, the standard for the UI: renders, board sources and notes.
- `catch sync` / `catch search` (`apps/cli`) exercise the whole core from a terminal.

## Done means

Run `pnpm check:local` on the committed change before pushing. For a stack use
`--base <lower-branch>`. During development run focused tests. Use `--plan` to inspect the
selection and `--full` to force the workspace and UI suites. See [local checks](docs/testing.md#local-checks).
`pnpm install` enables
`.githooks`, which check file and TypeScript function size in about a second before every commit and
merge (not rebase). Run `pnpm check:size` anytime. Paths select checks on PRs and main.
Main reuses complete PR UI/Chromium, WebKit, macOS and format checks on matching tree, base and head.
Merge groups run full CI. Only `CI ok` is required.

## Rules and what enforces them

| Rule | Enforced by |
|---|---|
| A crate depends only on lower layers; same-layer crates never depend on each other; adapters depend only on `catch-domain` and `catch-source` | `xtask` layers check over `layers.toml` |
| `rusqlite` only in `catch-store`, `tauri` only in `catch-desktop`, `notify` only in `catch-engine`, `clap` only in `catch-cli`, `catch-redact` only from `catch-engine` and `catch-chat`; ACP in `catch-chat` and the dev server's test agent; Tokio and `process-wrap` in chat and `agent-cli-maintenance` (Tokio also in Tauri and dev server); HTTP and TLS clients only in `catch-telemetry` and the updater | `cargo deny` bans with wrappers (`deny.toml`) |
| `catch-fixture` is a dev-dependency only, except in `catch-dev-server`, as is catch-store's `retrieval-candidates` feature; HTTP server crates/features require an explicit boundary decision | `xtask` fixture-deps, candidate-deps and `cargo deny` (`deny.toml`) |
| The CLI's normal and build dependencies exclude `catch-telemetry`, `ureq` and `native-tls` | `xtask` cli-deps check ([ADR-0009](docs/adr/0009-anonymous-diagnostics-and-usage-statistics.md)) |
| The page loads and sends nothing beyond the app and the shell's IPC | `apps/desktop/src-tauri/tests/content_security.rs` over the CSP in `tauri.conf.json` |
| Every Rust dependency is used; npm dependencies are pinned to exact versions | `xtask` unused-deps (`cargo-shear`) and npm-pins checks |
| Tauri commands forward to the engine and do no file or process IO; the shell runs no thread or queue of its own | clippy `disallowed_methods`/`disallowed_types` (`clippy.toml`), denied at the `catch-desktop` root |
| Formatting and lints are clean | `cargo fmt --check`, `cargo clippy -D warnings`, toolchain pinned in `rust-toolchain.toml` |
| Source files stay under 500 lines; exceptions only shrink | `xtask` lines check, `xtask/line-limit-exceptions.toml`; also before every commit and merge (`.githooks`) |
| TypeScript functions outside tests stay within 150 lines; Rust functions within a cognitive complexity of 25 | `scripts/function-size/check.ts` in `pnpm lint` and before every commit and merge (`.githooks`), which checks each function, ensures exceptions only shrink against the base and names changed functions near the limit; clippy `cognitive_complexity` (`clippy.toml`) |
| Product code reads agent ids and facts from the adapters; only adapters, the registry, fixtures, tests and the files listed with a reason in `xtask/src/agent_ids.rs` name an agent | `xtask` agent-ids check ([agent facts](docs/ARCHITECTURE.md#agent-facts)) |
| Non-test Rust holds no CJK string literal: text the user reads is worded in the UI (sending a typed code instead of an English sentence is a convention, not checked) | `xtask` cjk-literals check (allow-list in `xtask/src/cjk_literals.rs`) |
| UI text comes from `defineMessages` tables with the same keys in Chinese and English; components write no text or read attribute literally and no Chinese outside a table | `defineMessages` types (`tsc`) and `apps/desktop/ui/tests/ui-literals.test.ts` (exceptions only shrink) |
| Every `AGENTS.md` has a sibling one-line `CLAUDE.md`; this file stays under 150 lines | `xtask` guidance check |
| Each ADR has its own number, matching its `# ADR-NNNN` heading | `xtask` adr check |
| The layer table in ARCHITECTURE.md matches `layers.toml` | `xtask` generated check; fix with `cargo xtask gen` |
| Shared read models in `catch-query` use `Reader` | `xtask` query-reader check ([ADR-0012](docs/adr/0012-shared-read-models.md)) |
| Released store migrations never change; new ones sort after them | `xtask` migrations check against `--base` |
| A parser change that alters what archived records mean raises the adapter's `PARSE_VERSION`, which parses the archive again | `xtask` parse-versions check against `--base` over fixture snapshots |
| Source and fixtures hold no secrets | gitleaks over the checkout in CI |
| Workflows pin third-party actions to a commit, keep no checkout token and pass actionlint and zizmor | CI `workflow lint and audit` job (`.github/zizmor.yml`) |
| The UI's TypeScript bindings match the Rust commands | `xtask` generated check; fix with `cargo xtask gen` |
| UI layers: app → features → widgets → shared → lib, features independent, `shared` fetches nothing, every module reachable from an entry, only `src/api` talks to Tauri | dependency-cruiser (`apps/desktop/ui/.dependency-cruiser.cjs`) |
| A CSS class is defined in one stylesheet and cross-file references may only decrease | `apps/desktop/ui/tests/stylesheets.test.ts` |
| Page-wide key listeners go only through `useShortcut`, with one platform modifier | `apps/desktop/ui/tests/keydown-listeners.test.ts` |
| UI reads decide loading, first sync, sync-explained and failed states through `useReadView` / `useReadState`; browser flows poll a box rather than assert one read once | `apps/desktop/ui/tests/read-state-guard.test.ts` (exceptions only shrink) and `e2e-geometry.test.ts` |
| What the engine answers the UI's commands changes only on purpose | `ui_contract` (`catch-engine`) snapshot over `fixtures/ui-contract` |
| A release build never contains the engine preview's transport or native stand-ins | Vite plugin in `apps/desktop/ui/vite.config.ts` |
| The UI matches the v1 design (`docs/design/v1`); colours, type, spacing and corners come from the theme | `apps/desktop/ui/tests/tokens.test.ts` and review of each PR's 「设计对照」, compared locally (`match-design`) |
| TypeScript is typed, linted and formatted | `tsc`, oxlint, oxfmt |
| UI flows hold on the real engine | `e2e-engine` CI job: `apps/desktop/ui/e2e-engine` against `catch-dev-server` ([ADR-0013](docs/adr/0013-browser-flows-on-the-real-engine.md)) |
| The UI works in both WebView engines' relatives | Playwright under the packaged CSP runs Chromium smoke flows on ordinary UI and Rust PRs. Higher-risk PRs get full Chromium and selected WebKit checks. Main requires both suites for desktop changes. WebKit also runs daily ([coverage](docs/testing.md#browser-flows-on-the-real-engine)) |
| Tests pass on Linux, macOS and Windows | `cargo nextest`: Linux in xtask, selected macOS native jobs; Windows full tests stay release/manual-only for cost |
| Dependencies have no known RustSec or npm production advisories | weekly `Dependency advisories` workflow: `cargo deny check advisories`, `pnpm audit --prod` |
| ACP SDK/schema and bundled adapter/runtime updates receive an explicit compatibility review | `xtask` agent-pins check; [review checklist](docs/agent-format-drift.md) |

## Product rules no check can hold

- Browsing and indexing are read only: never write, lock, move or delete agent or project files.
  Explicit actions: native chat runs the user's agent via ACP; the Skill writes only its marked
  folder (ADR-0015 §6). Catch never edits project files; git history uses only the scoped
  read-only commands in ADR-0006, with hooks, external diff and optional locks disabled.
- Session content stays on the machine by default. Only a prompt the user sends starts model work
  through the selected agent's normal login, permissions and billing; Catch reads no credentials.
- About its own use Catch sends only the catalogued codes, enums and buckets of
  [docs/TELEMETRY.md](docs/TELEMETRY.md) (ADR-0009), from Rust straight to PostHog, never from the UI.
- No invented data in the product: no sample, placeholder or guessed values. Empty means an empty
  state; a failure shows the failure. Test data lives in `fixtures/` and tests only; development-only
  `catch-dev-server` and `catch-fixture` may load it into isolated temporary stores and never ship.
- A conversation shows its source title when recorded, with the user's first sentence as the fallback.
  Catch shows recorded words and counted facts without generating titles or summaries.
- macOS and Windows have the same features.

## Architecture changes

- Trace the normal entry points to the code that owns the behaviour. Put shared rules there and
  reuse its API from each caller. Apps compose and present. See the [code map](docs/ARCHITECTURE.md#code-map).
- Keep public interfaces narrow. Use types and visibility to enforce invariants, such as giving a
  query a read-only handle or an edit only the operations its write admission permits.
- For a new layer or crate, identify what it owns, who calls it and which dependencies its boundary
  rules out. Record changes to layer ownership, dependency direction or durable data contracts in
  the relevant ADR before moving code.
- For writes and boundary changes, check what existing callers and stored data depend on, including
  partial failure, retry and concurrent use where relevant. Test the invariant at its owner and
  exercise the normal entry points if they compose it differently.

## Code

- Write Rust and TypeScript (UI copy is Chinese first). Comments are English and explain why, for a reader who sees only the
  current code: no history, no "used to".
- Build what was asked: no speculative options, no error handling for impossible cases. Errors that
  can happen reach the user with a reason and a next step.
- Library errors use `thiserror`; apps use `anyhow`; logging uses `tracing`.
- A test earns its place by guarding behaviour a user or a later change depends on.
- Tests use isolated source homes, close database handles before TempDir cleanup, and inject clocks;
  record a failing regression assertion before the fix. See [docs/testing.md](docs/testing.md).

## Guidance

- This file and each directory `AGENTS.md` are the maintained instructions; each `CLAUDE.md` only
  contains `@AGENTS.md` so Claude Code loads the same text.
- A directory gets an `AGENTS.md` only for invariants local to it. Read the ones on the path of a
  file before changing it: `crates/store/`, `crates/engine/`, `crates/chat/`, `crates/adapters/`,
  `apps/desktop/`.
- When something goes wrong: first make it a check (test, lint or xtask) whose message points to the
  docs; if it cannot be a check, add one line with the PR link to the nearest `AGENTS.md`; otherwise
  leave it in the pull request. There is no mistakes ledger.

## Pull requests

- Branch standalone pull requests from `main`. Keep each PR small, focused and ready for review.
  Use a native GitHub stack for dependent PRs, never a PR based on another PR's branch outside one,
  and follow the [PR skill](.agents/skills/pr/SKILL.md).
- The description is the task's current status, written for the reviewer: what and why, how it was
  verified, what is left. Keep it short; run logs and fix history stay in commits, threads and CI.
- Handle all findings from a review round together, including low severity. Fix each valid finding,
  answer others on their threads, check the combined changes and push once per round.
- `main` takes changes only through squash-merged pull requests with one approval and a passing
  `CI ok`. Never force-push it.
- A PR that adds a store migration must pass `CI ok` against the latest `main` before merging
  ([ADR-0001 §8](docs/adr/0001-core-architecture-and-storage.md#8-one-writer)).
- Lockfile or generated-file conflicts are resolved by regenerating, never by editing by hand.
