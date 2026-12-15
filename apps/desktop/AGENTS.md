# Desktop app (`src-tauri` shell, `ui` React)

Decisions: [ADR-0002](../../docs/adr/0002-desktop-shell-and-ipc.md). Add a command with the
`add-ipc-command` skill.

- `src-tauri` forwards to the core and does no file or process IO (clippy denies it at the crate
  root). A use case that needs IO belongs in `catch-engine`, `catch-chat` (native chat) or
  `catch-store`.
- Commands by kind: a query of stored data goes through `read`; an edit that persists goes through
  `shared.writer` (`commands::write`), the engine's background writer; a live chat action (such as
  `chat_cancel`) forwards straight to `catch-chat`'s `Chats`, so cancelling a chat never waits for
  the database to be writable. The shell keeps no queue, thread or timer of its own. The state the
  UI shows comes from the engine's `SyncState` (`catch_domain`).
- A reason the core decides reaches the UI as a code (`catch-domain` types or a `CommandError`
  variant) with the facts the UI needs, never as a sentence (a `thiserror` message is not UI copy).
  Handle known codes exhaustively in `errorMessage` and give unexpected rejections readable fallback
  text (`ui/src/api/errors.ts`). Preserve retry and recovery semantics when mapping errors. Keep
  technical text from the failing system (OS, SQLite, Git) as it came, in a field documented as
  such (`SystemText` where it can be).
- A failure the user reads is a sentence in Catch's words: what failed, what it affects and the
  next step. The failing system's words never go into it or into a list row; they wait behind
  「详情」 at its end (`ProblemText`, `CopyableErrorState`), from `errorDetail` or the type's
  `…Detail` function. A rejection that carries only the system's words (`failed`, `chat_json`,
  `chat_path`) has no words of Catch's (`knownErrorMessage` is null): name what was being done
  instead of nesting the generic fallback (`failureSentence`, or `SettingsProblem failed=` in settings). Give a system condition Catch can recognise a code and its
  advice (SQLite busy or locked → `busy`).
- Report each failure once, where it happens: a page does not repeat a failure the sync recovery
  already explains (`SyncFailureContext` holds the failure the page shows, `null` where it shows
  none), and a summary links to where the details are. UI tests check the words with
  `expectTechnicalDetails` (`ui/tests/support/technicalDetails.ts`); each failure scenario that carries
  the system's words has a row in `ui/e2e-engine/design/system-text.spec.ts`.
- After changing commands, events or the types they carry, run `cargo xtask gen`; never edit
  `packages/bindings/src/index.ts` by hand (`cargo xtask check` compares it).
- Events only announce changes; data comes from commands. `DataChanged` names what changed
  (`catch_domain::Changes`), and a new write path names its category through
  `BackgroundWriter::submit`. Use the event to reload affected queries after a write. If an
  interaction needs a fresh value before it can finish, coordinate with that reload or update the
  affected cache entry directly. Live chat snapshots refresh on `ChatChanged`.
- In `ui`, only `src/api/` imports `@tauri-apps/` packages or `@catch/bindings`; features never import
  each other (dependency-cruiser). Every new `Api` method gets an answer in the tests' fake API
  (`ui/tests/support`) and, when the engine preview can serve it, in `src/api/engine.ts`. Use
  `ChatApi` for native chat and `ShellApi` for window, system and general settings operations.
- UI tests render on the fake API in `ui/tests/support` (`createFakeApi`), which answers from the
  test's data by key and applies no engine rule; a test states the engine's answers it needs and
  asserts the calls the UI makes (`ui/tests/support/README.md`). Test business rules in Rust and the
  UI's response to those answers in UI tests. `fixtures/ui-contract` records what the engine answers
  the UI's commands; update it with `UPDATE_UI_CONTRACT=1 cargo test -p catch-engine ui_contract`.
- `--mode engine` and `ui/e2e-engine` read the real engine through `catch-dev-server`
  (ADR-0013). Use `projects.json` for parsed reads, `agent-home.json` for recorded/live chat,
  and `design.json` for design-layout flows with both clocks fixed. Native-only calls use
  `preview-native.ts` and explicitly named native tests.
- Every TanStack Query key is built in `ui/src/queries` (`ui/tests/query-keys.test.ts`), with
  `queryOptions` for each query that only calls the `Api`. Register each prefix in
  `ui/src/queries/changes.ts` when `DataChanged` can make it stale. For other prefixes, document the
  specific event, cache update or stable value that governs freshness alongside the query. Scope
  explicit invalidation, refetch and reset calls in UI features to an exported query key or prefix.
- `ui/src/shared` presents what it is given. A component or hook several pages use that queries the
  API goes in `ui/src/widgets`; one used by a single page stays in its feature.
- The UI takes agent names, links and chat targets from `listAgents` / `chatCapabilities`;
  presentation keyed by an agent id (theme colours) falls back for an unknown agent.
- Page-wide keyboard shortcuts go through `useShortcut` (`ui/src/shared/keyboard.ts`): ⌘ on macOS,
  Ctrl on Windows, never both. A key for one element uses its `onKeyDown`
  (`ui/tests/keydown-listeners.test.ts`).
- An empty state appears only after a successful read; `no_data_yet` means the first sync is still
  running and shows progress. Errors show the reason and a retry.
- Until a read answers, show nothing it would decide (no empty result, zero or invitation to write):
  content loads in a skeleton of its shape, a refresh keeps the old content dimmed beside a
  spinner, one loading signal per region (`docs/design/v1/decisions/loading-states.md`).
- A read's state is decided by `useReadView` (`ui/src/widgets/ReadView.tsx`), which shows the
  skeleton, the first sync, the sync's recovery or the failure until the data is there, or by
  `useReadState` (`ui/src/widgets/readState.ts`) where the region words its own failure; reads that
  combine queries are listed with a reason in `ui/tests/read-state-guard.test.ts`.
- An action that waits on the core or the system takes no second press while it runs: `Button
  pending` / `MoreMenu pending`, or `usePendingAction` (`ui/src/shared/pending.ts`), which guards within the press itself
  before React renders; a local, synchronous change needs neither. Its spinner shows only after `PENDING_DELAY_MS` and then for at least
  `PENDING_MIN_MS`, so a fast action shows nothing. A running button keeps its label, colour and
  focus (`aria-disabled`, not `disabled`); controls that would race it wait. A comment says why
  when a repeat press must still act (copying a streaming body) or the call must start inside the
  gesture (the clipboard). See `docs/design/v1/decisions/action-feedback.md`.
- An action that cannot run uses native `disabled`, with muted styling, a default cursor and no
  active hover feedback; ignoring a click, changing only its colour or focusing a notice is not a
  disabled state. Bind availability to the control as well as guarding its handler. A focusable
  `aria-disabled` control must guard mouse and keyboard activation and show the same disabled
  feedback; an action already running follows the pending rule above. Custom styles must preserve
  these states. Verify unavailable, pending and recovered states, including hover, on the real engine
  (`ui/e2e-engine/design/unavailable-actions.spec.ts`).
- Words while something waits only when they tell what a spinner cannot: a failure's reason and next
  step, waiting on the user or another system, a long action's step or progress, a consequence.
  A button's label does not turn into 「正在…」; the earlier approved exceptions are listed in
  `docs/design/v1/decisions/action-feedback.md`.
- A page is a folder `ui/src/features/<page>` plus an entry in `ui/src/app/pages.tsx` and its rail
  name in `ui/src/app/messages.ts`; which page is open is state of `src/app` alone.
- Keep each navigation value in one place. Use a discriminated union for mutually exclusive
  workflow phases with different data, such as connecting, choosing a recovery directory and
  reporting a reconnect failure.
- Every text the UI shows, `aria-label`s included, comes from a `defineMessages` table
  (`ui/src/lib/i18n.ts`) of its module: Chinese first, and the type requires the same keys in English.
  `ui/tests/ui-literals.test.ts` fails on text written into JSX and on Chinese outside a table; a
  module that lays out dates itself is listed there with a count that only shrinks.
- Colours, type, spacing and corners are the variables in `ui/src/shared/theme.css`; the brand's name
  and mark are in `ui/src/shared/brand.tsx` (PRD NFR-18). The theme has two layers: a palette of the
  design's raw values, read only by the theme blocks, and roles (`--color-*`, `--text-*`, `--space-*`,
  `--radius-*`…) that components use. Stylesheets and components name no colour, font size, spacing or
  corner of their own (`ui/tests/tokens.test.ts`). Only line geometry is written out: border and
  outline widths, an outline's offset, and the 1px gap that keeps adjacent rows' backgrounds apart.
- Check the UI with `pnpm --filter @catch/desktop-ui check` and `pnpm --filter @catch/desktop-ui e2e:engine`.

## Design

The v1 design in [docs/design/v1](../../docs/design/v1/README.md) is the standard for the UI: its
renders, its board sources (exact sizes and colours) and its notes on why each page is the way it is.
The `match-design` skill is the workflow.

- Before changing a page, read its render, its source and its notes. The README maps each page to
  them and links to the approved design decisions.
- Emphasize at most one primary action in each action area, and label it with the user's next step.
  Outline alternatives; use text or unbordered icons for copy/details. Use shared `CopyButton` for
  local copies, preserving streaming/redaction/context semantics. See `docs/design/v1/decisions/copy-actions.md`.
  For new or revised notices, use a close
  icon with an accessible name when the control only dismisses the notice. State the consequence
  in text when an action interrupts work or discards changes.
- Recovery notices explain what happened and how to continue. Keep readable content visible during
  recovery, collapse technical details by default, and label the state that actually occurred.
- `pnpm --filter @catch/desktop-ui screens` takes the same pictures as the design's renders, locally
  in `ui/screens/`, each module on the real engine's design or content fixture (the `server` it
  exports). Add each new or redrawn state to the `shots` array of a `*-screens.ts` module.
- A pull request that changes what the UI shows has a 「设计对照」 section: for each page it touches, the
  design's render, the local screens compared with it and every difference that is left, with its
  reason. Record each approved difference in its own file under `docs/design/v1/decisions/` and link
  that file in the pull request.
- Check action hierarchy and copy feedback in normal/focused/pending/success/failed screenshots.
- A value the design uses that the theme lacks is added to `theme.css` as a palette value and a role,
  never written into a component.
