# Test isolation and regression evidence

## Local checks

Run the test for the behavior you are editing first. After committing, run `pnpm check:local`
before pushing. It defaults to `origin/main`. Supply `--base <lower-branch>` for a stack.
Use `--plan` to print the commands without running them. A missing base is an error.
Use `--full` to force `cargo xtask check --base <base>`, lint, formatting, script types
and the desktop UI suite, including after a local environment change.

- Documentation runs lightweight repository checks. CSS runs style, token and font tests
  and a UI build. Other desktop UI changes run the UI suite. Website changes run its own checks.
- Rust source changes run repository checks, Clippy and nextest for the affected packages and
  their transitive consumers from Cargo metadata. Domain, IPC, migration, adapter, build input
  and unknown paths select full checks. Mixed changes combine the applicable checks.
- Run relevant script tests, Playwright flows and design comparisons separately. CI selects
  checks from the whole PR independently of local results.

The first run compares the working tree to the merge base, including untracked files and both
sides of renames. After a successful run on a clean, unchanged commit, `target/local-check.json`
saves its ID. Subsequent runs in this checkout compare against that ancestor if the base, fork
point and tool fingerprint still match. Changes to the base, divergent history or a missing
record restore the branch comparison. Migration and parser guards always use the supplied
base when selected. Preview and dirty runs never advance the record.

## Test isolation

A source-consuming package has
`catch-source = { workspace = true, features = ["test-isolation"] }` in its **dev-dependencies**.
`test-hygiene` enforces this for each consumer, so running one package's integration tests also
has protection. Do not enable this feature in production dependencies or release packaging.

The guard checks adapter discovery paths, JSONL reads and watcher roots against the build user's
real `~/.claude`, `~/.codex`, and configured `CLAUDE_CONFIG_DIR`/`CODEX_HOME`, captured by tracked
`option_env!` values when the test binary is built. Rebuild tests before running under a different
account. A subprocess's temporary HOME/config overrides cannot remove these protected roots or
make its own fixtures forbidden. The guard resolves links and existing ancestors of missing files;
recursive watcher roots are checked again on refresh and must not contain a protected directory.
Test watcher backends that can follow nested links have link traversal disabled. Use a `TempDir`
and an explicit `HostEnv` for sources. A violation exits the test process with code 86 before
source IO, rather than panicking: the engine intentionally catches parser panics, and must not
hide a test isolation violation. This is an application IO tripwire, not an OS sandbox for
arbitrary code or subprocesses. New source IO paths must call the same guard before access.
The optional `CATCH_TEST_DENIED_SOURCE_DIR` adds a synthetic protected root for the guard's own
subprocess tests; it cannot remove the real protected roots.

Background archive tests inject an in-memory launchd runner into the manager. A temporary HOME
isolates the plist but not the login's launchd domain. Test builds must never invoke launchctl.
Exercise real registration only in the installed macOS acceptance checks.

The repository's real `fixtures/` directory remains readable when the checkout is itself under
`~/.codex/worktrees`. Only paths that resolve inside that exact directory are exempt; a symlinked
fixture root or a fixture link to external agent data is not exempt.

Integration tests can leave `target/debug/catch` and `target/debug/catch-desktop` built with
the guard. If a manually launched binary exits with code 86, rebuild its package with
`cargo build -p catch-cli` or `cargo build -p catch-desktop`. `cargo run -p catch-cli -- sync`
and `pnpm dev` also build their corresponding ordinary binaries.

Close database readers, writers and engines before their temporary directory. Local variables
drop in reverse declaration order; struct/tuple fields drop in declaration order. Avoid keeping
`(TempDir, Engine, ...)` as a single value. Where cleanup is tested, explicitly call `TempDir::close`
after dropping all handles, so Windows cleanup errors are asserted instead of ignored by Drop.

Test retention and calendar behavior with an injected clock. The runtime log's tracing layer
accepts a clock function; its disk writer and diagnostic reader already accept a timestamp.
Retention tests advance that timestamp across boundaries. A constant is safe when it is the
injected time for both fixture and operation; it must not be compared against the wall clock.
UI clock-dependent tests use a controlled system clock or an explicit `now` argument.

For a regression assertion, temporarily remove the fix (or inject the specific bad behavior),
run the targeted test, and verify that its behavior assertion fails. A compilation failure is
not evidence. Restore the fix, rerun the test, and state in the PR, in a line, which assertion
failed without the fix and passes with it. Do not change committed source while another check is
reading that same worktree.

The store's build-script regression compiles the actual script once, then runs that executable
with two isolated worktree directories. Each invocation must embed only that worktree's migration
paths, including migrations absent from the directory where the executable was compiled. Cargo
provides `CARGO_MANIFEST_DIR` at runtime; embedding it in the build-script executable can silently
omit migrations when worktrees share a target directory.

## Rust build cache

Each worktree builds into its own `target/` at the worktree root, and only there. Do not point
`CARGO_TARGET_DIR`, `build.build-dir` or `--target-dir` outside the worktree or at a directory
another worktree uses: Cargo can then reuse an artifact compiled from the other checkout (the
xtask guard and the store build-script regression above exist because of this). Reuse the same
`target/` for fixes, targeted tests, the full check and the check after committing; an independent
review does not need an empty cache. For a required clean build, run `cargo clean` in the worktree
first instead of creating a second target.

`pnpm check:local` and the size hooks use sccache when installed and no wrapper is set in the environment.
For example, install it with `brew install sccache` on macOS. It can reuse third-party
compilations across worktrees. Check hits with `sccache --show-stats`. Set `RUSTC_WRAPPER=`
to opt out. Keep the same profile for direct Cargo commands (PowerShell uses `$env:`).

```sh
export CARGO_PROFILE_DEV_DEBUG=0
export CARGO_INCREMENTAL=0
# Optional, when installed and no other wrapper is configured
export RUSTC_WRAPPER=sccache
```

The two Cargo settings drop debug info and incremental state. Assertions, overflow checks and
tests remain enabled. Changing settings creates a second set of artifacts in the same directory.

A worktree's build output goes with it. Remove a worktree once its pull request is merged or
abandoned (`git worktree remove <path>` deletes its `target/`); to free space but keep the
worktree, run `cargo clean` in it while nothing builds there. To see what the worktrees use:

```sh
git worktree list --porcelain | sed -n 's/^worktree //p' | while read -r w; do du -sh "$w/target" 2>/dev/null; done
```

## Windows validation

Windows full Rust tests intentionally run only in release or manually through the Windows
validation workflow. The smaller Windows user base does not justify adding their compile time to
PR, main or merge-group CI. Keep the existing lightweight packaged-adapter startup checks in PRs.
For a Windows-sensitive change, run manual validation when needed and fix failures without making
the full Windows suite a routine merge gate.

Choose `core`, `installer` or `all` in **Windows validation**. Core runs can reuse a successful
build on the same branch or on main. **Windows Rust dependency archive** checks for a matching
archive when the lockfile, a Cargo manifest, the Rust toolchain or `.cargo/` changes on main.
It also runs weekly to cover hosted image changes. Run it manually on main to refresh early.
The seed and manual build must use the same Cargo settings. The archive contains compiled
third-party dependencies for desktop tests, the Dev package and the offline ACP peer.
Cargo fetches Windows sources during restore. A missing archive falls back to a cold build.

Manual and release Windows tests use the `windows-ci` nextest profile. It reports slow tests once a minute
and terminates a test after three minutes. Compare Cargo's `Finished` line and nextest's
`Summary` separately, and check for a cache hit before comparing build times. Only the manual
Dev installer skips NSIS compression. Release test settings are scoped to the workspace test step.

The manual installer job checks Markdown retention on an ephemeral hosted Windows desktop.
It requires unused Dev profile directories, opens the two installed app exports in Vim after
exit and silent uninstall, then reinstalls and checks the initially clear data deletion box.
The default library must disappear and the external snapshot must remain readable. The snapshot
tests the uninstall boundary only. Engine tests exercise the move itself.

## Rust test ownership

Startup diagnostics use process/transport provenance and ACP error codes, never stderr text, to
classify failure. The stage distinguishes spawning, initialization and opening a session. Stderr
enrichment retains that type, the bounded/redacted output and the single initialization-recovery
policy. Process exit status is observed by the existing single tree wait and labelled as after
cleanup: it may reflect Catch's termination, so it is not claimed as the original crash cause.
`catch-chat` startup tests exercise both ACP versions, and the real-engine system-text flow keeps
raw diagnostics collapsed while explaining authentication and protocol recovery.

Keep projection rules in `catch-query` and writer or recovery rules in `catch-engine`. When a
regression needs the engine and concrete adapters together, put it in
`crates/core-tests/tests` and run `cargo test -p catch-core-tests`. This package composes the
engine and registry through their public APIs. CLI integration tests start the `catch` binary
and check its commands or output.

## The UI's component tests

Vitest renders the UI on the fake API in `apps/desktop/ui/tests/support/` (`createFakeApi`). It
answers each method from the test's data as given and applies no engine rule: its only work is a
lookup by key (a project's conversations, a conversation's history, a preview by path). A test that
needs the engine's answer after an edit or a chat action states it, with `afterWrite` and
`nextSnapshot` (`tests/support/engine-answers.ts`) changing its data when the call lands, and
asserts the call's arguments and how the UI shows the answer. How to write one:
`apps/desktop/ui/tests/support/README.md`.

The engine's `ui_contract` loads `fixtures/ui-contract/scenario.json` into a real store and records
what the commands the UI calls answer in `snapshot.json`, so a change to them shows in review. For
an intentional change, run `UPDATE_UI_CONTRACT=1 cargo test -p catch-engine -p catch-chat
ui_contract` and review the generated fixtures. The chat reducer's packets for an initial
snapshot, incremental updates and a reset after the cursor expires are recorded the same way.
Test business rules in the owning Rust crate and test how the UI handles the answers in component
tests.

`apps/cli/tests/retrieval_eval/` runs the real `catch` binary on the synthetic pilot in
`fixtures/retrieval-eval` and records, for each query, where the conversations holding the answer
rank and why a miss was missed. It also measures other searches on the same snapshot, which only
tests build: catch-store's `retrieval-candidates` feature belongs in dev-dependencies, which
`cargo xtask check` (candidate-deps) enforces. When search changes on purpose, run
`UPDATE_RETRIEVAL_EVAL=1 cargo nextest run -p catch-cli --test retrieval_eval` and review the
results diff ([format](../fixtures/retrieval-eval/README.md)). Keep real session manifests,
annotations and individual results out of Git. CI checks the staged paths and scans the
public reports for session identifiers with `bash .github/scripts/check-retrieval-fixtures.sh`.

## CI selection

Ordinary PRs target two minutes from push to `CI ok`, including queue time. Measure the 90th
percentile separately for each profile. Native, packaging and workflow changes can take longer.

- Documentation, local check tooling and the website skip desktop builds. Website PRs run the
  static checks and build. Main and daily regression add website browser tests.
- The root manifest is shared. Only the exact local check command and its lint test suffix can
  change without selecting the shared install checks.
- Desktop UI changes run type checks, dependency checks and the production build alongside
  Vitest. Portable Rust changes retain the full Linux `cargo xtask check`. Both run real-engine flows.
- Merge groups run full CI. Main selects paths since a successful main push on the first-parent
  history of the preceding tip, covering changes whose queued runs were superseded.
  Branch creation runs full checks without a predecessor. When a new repository replaces
  a placeholder commit, CI verifies that the complete checkout contains a parentless tip
  and runs the full suite without reusing PR checks. Other forced updates fail validation.
  The Linux job checks a normal push against the preceding tip.
  Migration, parser version and line checks also compare it to each pending first-parent base
  back to the last successful push. A migration introduced and edited inside that range must
  still match the first version that reached main or pass the conflict checks below.
  Only a single verified merge can reuse PR checks.

### Missing main history

Main searches successive pages of successful pushes for a first-parent ancestor of the
preceding tip. A failed request is retried once. Check Actions access and rerun failed jobs
after an outage. If records have expired, set the repository
variable `CATCH_CI_CHECKPOINT` to the full commit SHA of a documented successful main push
in this repository. CI checks that it is a first-parent ancestor of the preceding tip
and replays all outstanding changes. Without a verified ancestor, CI stops.
Validate the pending range from that checkpoint before releasing.

### Conflicting migrations

If two main builds published different SQL under one ID, keep releases blocked. The debug
writer checks SQL checksums before applying new migrations. Appending SQL alone cannot recover
a database that already has the other checksum.

1. Use the failing base SHA and the migration path printed by CI to recover both exact SQL
   versions with `git show <sha>:<path>`. Reproduce both database histories in temporary
   stores. Keep the current migration file intact.
2. Submit one reviewed repair PR against current main. Document the compatibility decision in
   ADR-0001. Implement a narrow recovery for that ID and those exact checksums in the store.
   Add a forward migration if needed. Exercise both histories through normal startup in debug
   and release builds. Verify preserved records, equivalent final schemas and clean reopening
   in both profiles. Assert rejection of unrelated SQL checksums only in debug builds, where
   startup enforces that check.
3. Run `cargo xtask pending-migrations <conflicting-tip>` to get the required integration
   test filename. The target is `repair_<pending-tree>_<current-tree>`, using the Git tree IDs
   of `crates/store/migrations` on that tip and HEAD. Commit the repair before computing the
   IDs. In that target write top-level tests `from_pending` and `from_current` for the two
   actual histories. Use isolated stores, close handles before cleanup and assert the checks
   above in each test. Rerun the command for each conflicting tip.
4. PRs and merge groups check new and modified repair targets against the named main history
   before merge. Main repeats the check when it encounters the conflicting version. CI
   requires both tests to run and pass under both dev and release profiles. A missing,
   ignored or failed test blocks recovery. Changing either migration tree requires fresh
   proof for a new repair. Maintenance edits to an existing target replay its original pair
   of main revisions. A file mode change alone cannot qualify. This check only applies to
   SQL differences at intermediate tips. Missing or
   misordered migrations fail. The preceding and last verified main tips and every PR still
   require unchanged SQL. Require a green main run before releasing.

## Native macOS tests

On a normal push to main, changes confined to known frontend files, local checks and documentation
skip the core and desktop Rust test jobs. Native-facing UI, Rust, build and dependency inputs,
unknown paths, unreliable comparisons and merge groups retain native coverage. WebKit selection
is independent. A selected package smoke test always requires native coverage.

`daily-regression.yml` runs `cargo nextest run --workspace --locked` on one macOS runner at
03:47 UTC and on manual dispatch. This covers both core and desktop tests alongside the existing
website, WebKit and reviewed agent format jobs. The separate installed-app smoke schedule is unchanged.

## Browser flows on the real engine

`pnpm --filter @catch/desktop-ui e2e:engine` runs `apps/desktop/ui/e2e-engine` in Chromium and WebKit on the
engine preview (ADR-0013). One UI build is served by four previews, each backed by its own
`catch-dev-server`. The first loads `fixtures/engine-preview/projects.json`, parsed conversations,
into a new store. The design server uses `fixtures/engine-preview/design.json` with the server and
browser clock fixed to `2026-11-17T16:38:00+08:00` and the browser time zone set to `Asia/Shanghai`.
On Unix, run `pnpm --filter @catch/desktop-ui e2e:engine --project=design update-resume.spec.ts`
to exercise Codex update recovery through the real engine and maintenance core. The design
server's `/reset?cli-maintenance` mode creates a private standalone installation. The test
supplies an offline ACP v2 peer, stages a version change, and checks the resumed session ID,
recorded history, unsent draft and absence of prompts after automatic and manual recovery.

The agent-home server copies
the recorded agent files `fixtures/engine-preview/agent-home.json` names into a home of its own and
syncs them with the registry's adapters, for the flows in `e2e-engine/agent-home` (Playwright
project `agent-home`). That server also runs live chat on the real catch-chat against
`catch-fake-acp-agent`, a scripted ACP agent built with it; `apps/dev-server/tests/live_chat.rs`
drives the same through HTTP. It stands in for both Claude Code and Codex. A prompt that mentions
tests asks permission first, one that says to wait works until cancelled, one that says to crash
ends the agent a moment later, and any other gets a streamed reply; started as Codex's adapter, it
acknowledges text sent into a running turn. Flows that send, stop, queue, steer, answer a request or reconnect belong here
(`e2e-engine/agent-home/chat-turns.spec.ts`). It also edits a file, runs
a failing command and replies with an image; `POST /control/agent` makes connections find the
conversation occupied or the user logged out. Each request replaces this opening state; omitting
`open` clears it. `missingCli` removes the named agents' CLIs until reset; omitting it or sending
`missingCli: []` does not restore removed CLIs. Reset clears the opening state and restores the CLIs
(`e2e-engine/agent-home/chat-states.spec.ts`). `POST /control` with `{ "method", "hold" }`,
`{ "method", "delayMs" }` or `{ "method", "error" }` holds, delays or fails one call until the same
request with the method alone clears it; a reset clears every control. `--now <rfc3339>` starts the
server's clock at that time; the UI reads the browser's clock, so pin it too (`page.clock`). `fixtures/engine-preview/design.json` holds the design's sample as
agent files (`design/generate.py` writes them; run it again after changing it) and the settings
the user made in Catch as `edits` (and `folders_allowed` for the macOS folders the user let Catch
into), for the design's screens on the engine. The preview builds ask them for the reads and the edits
`src/api/engine.ts` lists and listen to their events. Locally,
Cargo builds the server on demand. CI builds it first, passes `CATCH_DEV_SERVER` and requires the
flows for UI and Rust changes. Use parsed fixtures for read/edit rules, recorded agent files for chat, and the design fixture
for layout flows. Each flow starts with `POST /reset`, which puts the
fixture's store, and its agent home, back. The recorded files keep the dates the agents wrote, so
agent-home flows reach conversations through search or 要处理, not through date filters.
The flows share the servers and run one after another.

## Installed native continuation

The final stable installer smoke and the existing manual package workflows run the
installed app through native accessibility for both recorded fixture agents: resume the original
session, deliberately send once, observe the complete scripted reply, close the connection and
confirm that its ACP process exits while the app remains running. The external test-only peer is
the same `catch-fake-acp-agent` used by Linux browser flows; custom-adapter launch uses ACP v1.
Real bundled adapters retain their independent ACP v2 initialization and signature checks.
There is no provider login, model call, debug port or product-only smoke command.

The app receives a closed environment rooted in its disposable home. Source and project hashes
must remain unchanged. Audit evidence rejects missing/wrong resumes, new sessions, duplicate sends,
incomplete turns and unexpected process starts. `continuation.test.ts` exercises that contract
against the native peer when `CATCH_SMOKE_OFFLINE_AGENT` points to it. The native UI gate runs only
in release/manual package checks, not routine PR/main/merge-group CI. See [release smoke](release.md).

## Packaged agent startup

`scripts/release-smoke/run.ts` and `windows.ts` initialize both adapters from the installed
package before exercising the app. The ACP response must negotiate v2, identify the adapter and
advertise session capabilities, matching `catch-chat`'s `runtime_v2::open`. A process exit, malformed
response, missing capability or 15-second deadline fails the gate with a bounded stderr tail.
The probe keeps stdin open through initialization and then terminates and waits for its process;
Unix cleanup includes the owned process group and Windows uses `taskkill /T` while the leader lives.

These checks inherit no credentials or JavaScript startup options. Homes and configuration are
temporary; Claude gets an unavailable CLI path and Codex gets `codex-cli.cjs`, a test-only
app-server peer that permits only initialization and configuration/auth-status reads. No session
or prompt is sent. This proves packaged runtime/adapter startup, not authentication or a resumed
model turn. The separate Linux offline ACP recordings verify the real CLI/model protocol.

PR CI runs the Windows pinned adapters directly and signs temporary copies of the macOS packaged
adapters with `scripts/sign-macos-agents.sh`, the same Hardened Runtime/entitlement step as release.
The regression checks the actual signatures' runtime flag and required entitlements, initializes
both adapters, then explicitly clears JIT permission and requires signature-contract rejection.
Some CI hosts still permit startup without JIT permission, so startup alone cannot prove that a
release carries the required permissions. Signed final packages receive the same signature check.
It uses ad-hoc signing, so no release certificate is needed. To run this on macOS after
bundling the agents, set `CATCH_SMOKE_AGENTS` to their directory and run
`node --test scripts/release-smoke/agent-signing.test.ts`. Developer ID signing, notarization and
both native macOS architectures remain final-release checks.

## Sync at scale

`cargo xtask corpus <dir> --preset small|large` writes a synthetic home directory under
`<dir>/home`: Claude Code and Codex sessions in the record shapes of `fixtures/`, filled with
lorem ipsum and Chinese filler. `large` holds about 6,000 sessions in 240 projects (3 GB), a
400 MB Claude Code session, two 300 MB Codex rollouts (one zstd-compressed) and a 48 MB line per
agent; `small` has the same shape in 56 MB. A preset written to the same directory always gives the same bytes;
raise `corpus::VERSION` in `xtask/src/corpus.rs` when the output changes, so results from
different corpora are not compared.

`cargo xtask scale <dir>` then builds `catch` in release and runs `catch sync` three times with a
cleared environment whose `HOME`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `CATCH_DATA_DIR` all point
inside `<dir>`: the first import, a sync with nothing new, and a full re-parse after deleting
`index.db`. It records wall time and peak RSS (`/usr/bin/time -v` on Linux, which needs GNU time,
`/usr/bin/time -l` on macOS) in `<dir>/scale.json` and `<dir>/scale.md`, and fails when a sync
fails or misses a corpus file or session. It refuses a corpus directory that overlaps the real
`~/.claude`, `~/.codex`, `CLAUDE_CONFIG_DIR` or `CODEX_HOME`. The `Sync at scale` workflow runs the
`large` preset weekly on Linux and macOS and keeps the results as artifacts; it has no thresholds
yet.

The same workflow records the desktop Markdown library separately in `markdown.md`.
Run `cargo test --locked --release -p catch-engine --lib markdown_library_at_scale -- --ignored --nocapture`
to reproduce it. An isolated profile grows from 100 to 1,000 to 6,000 single-prompt conversations
in groups of 25. After a warm-up, each number is a median of seven wall times in milliseconds.
Listing includes live file presence checks. Reading covers one short document. Reconciliation
forces an unchanged pass and verifies it renders nothing. Setup, IPC and UI time are excluded.
All presets use the same sizes. Missing documents fail the job, timing has no threshold.

The weekly job also records `export.md`. It creates a fresh corpus of the selected preset in a
temporary home, imports it with the Release CLI, then completes first run and enables Markdown.
Each measurement starts a new CLI process. Backfill writes all sessions. An unchanged sync writes
none. The next two runs append one prompt to the largest plain Claude Code file and replace that
entire source with a one-prompt conversation. Both must publish exactly one body with the new text.
The test checks registrations against disk and counts the full lengths of published bodies by file
identity and modification time. These are logical Markdown bytes, excluding journal, manifest and
filesystem overhead. Archive, index and backup sizes use the same store accounting as My Data.
RSS includes CLI startup and sync. Generation of the source corpus and result checks are untimed.

To reproduce from the repository root on Linux or macOS with `jq` and the same time utility:

```sh
cli=$(cargo build --locked --release -p catch-cli --bin catch --message-format=json-render-diagnostics |
  jq -r 'select(.reason == "compiler-artifact" and .target.name == "catch") | .executable')
PRESET=small CATCH_SCALE_CLI="$cli" cargo test --locked --release -p catch-engine --lib markdown_sync_at_scale -- --ignored --nocapture
```

### Design flows and native stand-ins

`e2e-engine/design` runs on `design.json` at port 4182, through the preview at 4176.
Its shared test fixture resets the server before each flow and fixes the browser clock to
2026-11-17 16:38 +08:00, matching the server's `--now`. The design data is parsed from agent
files: project counts and artifacts are the engine's answers.

`src/api/engine.ts` forwards every read and write to catch-dev-server. Handoffs, file references, file history, redaction,
source settings, retries and recovery go to the same Rust owners as the desktop. `preview-native.ts`
provides only browser substitutes for native shell operations. Tests install explicit fixed outcomes
with `page.addInitScript` before navigation; `native-*.spec.ts` names the native-only coverage.
Production builds reject the engine transport and native stand-in.

`e2e-engine/content` runs on `content.json` at port 4183, through the preview at 4177, with the same
clock. Its agent files (`fixtures/engine-preview/content/generate.py`, records in the design
sample's recorded shapes) hold what a conversation shows: file references and previews, inline code
and JSON, highlighted code, pictures, office documents a command wrote, same-named project folders, an archived
conversation, 52 hits of one search and a long conversation. Files too large for the repository are
written by the server (`generated`). Diffs come from the scripted agent's review and renderer turns.

A flow injects a fault at the layer that owns it (ADR-0013): a real condition in the server's home
when the engine's own classification is what the UI shows (`POST /control/faults`: `unreadable`
paths, `isolate` records, a `writer` another process holds); a server control when the fault is in an answer (`POST /control`,
`/control/agent`, and the `sync`, `watch` and `reindex` faults built from the engine's types); a native
stand-in for what only Tauri answers; and `page.route` only for what breaks between the server and
the renderer (a corrupted answer, a highlighter chunk that does not load). Faults hold across
resets until replaced; the test fixtures clear them before each flow. `unreadable` needs a user the
system refuses: a root shell, or a sandbox with every capability, reads the files anyway and the
server answers 409 (`setpriv --inh-caps=-all --ambient-caps=-all --bounding-set=-all` drops them).

Run only Chromium locally with
`e2e:engine --project=chromium --project=agent-home --project=design --project=content`. The
corresponding WebKit projects are `webkit`, `agent-home-webkit`, `design-webkit` and
`content-webkit`. An ordinary UI or portable Rust PR runs the `chromium` project on one Linux
runner against the real engine. `CATCH_CHROMIUM_SMOKE=1` with `--project=chromium` starts only
the projects fixture and its preview. This covers startup under the packaged CSP, navigation, search
and settings. The `full` profile runs all four Chromium projects. For platform-sensitive changes
(`full-webkit` in `.github/scripts/classify-ci-paths.sh`), PRs require both complete suites.
Main requires both for desktop changes. WebKit also runs daily on macOS.

Smoke runs cannot authorize reuse. A squash into main can reuse UI checks with all three Chromium shards, and
the two WebKit shards independently, when the PR tested the same tree against the exact base and head.
Workflow and Rust dependency changes trigger fresh runs. Package manifests or pnpm input changes
also rerun UI and Chromium so main can refresh the Playwright cache.

In CI, Playwright retries a failed engine test once in a fresh worker on the same runner.
A second failure fails the job. The GitHub reporter identifies flaky tests. The job summary
counts them per project and CI keeps the first failure's page state for seven days even if the
retry passes. Check that evidence when investigating intermittent failures. Local runs default
to no retries so the first failure is visible.

Each WebKit shard uses two workers across independent fixture servers. Each project has a
one-worker limit because its tests reset and edit the same store. Keep mixed-browser runs at the
default of one worker because Chromium and WebKit share those stores.

Content runs alongside design on the first shard. Giving that shard slightly more tests balances
the time spent on the serial design suite. To reproduce either shard, run
`PWTEST_SHARD_WEIGHTS=52:48 pnpm --filter @catch/desktop-ui e2e:engine --project='*webkit' --workers=2 --shard=1/2`
or use `--shard=2/2`. The weights are an internal Playwright option. When upgrading Playwright,
use `--list` to check that the shards still split design as intended and together cover the full
WebKit suite exactly once. Compare the elapsed time of the slower shard and the sum of both job
times. The per-project test durations in the job summaries overlap.

`pnpm screens` takes every module's shots on the engine, on the fixture its `server` names
(`design` or `content`): it builds the engine preview and starts that fixture's server at its own
ports. A shot starts the store over with its `faults` and readies it in `prepare` (controls,
`call` for an edit the scene needs first, `startOver({ start })`); native answers come from the
page's `catchNativeStandIn`, set in `act` before a reload. Protected-folder shots show their state
only on macOS. `SCREENS=artifact,home` takes only those modules.

Every browser flow runs on the engine; there is no in-memory browser suite left. A prompt that
says to step waits for the ACP session updates a test hands it with `POST /control/agent/step`
(`stepAgent`), one step at a time, until a step ends the turn: the transcript states a live turn
goes through (work batches, growing replies, output revisions, turn changes) come from real
catch-chat. Steps go to whichever stepped turn takes them first, so a flow runs one at a time.
`POST /reset?folders-unasked` starts the store with no protected folder asked about, for the grouping flow that runs on macOS only (Linux builds of the engine do not group by protected
folders). A fixture's `temporary_images` puts pictures in the temporary directory an agent gives a
session (Claude Code's scratchpad, under `CLAUDE_CODE_TMPDIR` in the server's directory), and
`{scratchpad:<session>}` in a `replace` value writes that directory into the records. A prompt that
says to fail stops at the model's token limit a moment later, which ends the turn as failed. A
reset fails the calls a control still holds, so none of them lands in the store started over.
