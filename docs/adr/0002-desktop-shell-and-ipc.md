# ADR-0002: Desktop shell, IPC and UI structure

- Status: accepted, 2026-11-20; §2 revised 2026-11-24

## Context

The desktop app is a Tauri 2 shell around the Rust core with a React UI. Agents will add many
UI features and commands in parallel, so the boundary between Rust and TypeScript has to stay
typed, testable without Rust, and hard to bypass.

## Decisions

### 1. A thin shell

`catch-desktop` composes the core: it hands the registry's adapters to the engine, runs sync on a
background thread, and forwards commands to the store. It does no file or process IO itself;
clippy's `disallowed_methods`/`disallowed_types` are denied at its crate root. While it runs it
holds the writer lock (ADR-0001 §8); when `catch sync` holds it, the app waits and says so. Its
data directory comes from `catch_store::default_data_dir`, not from Tauri's identifier, so the CLI
and the app share one when built for the same channel.

Commands that read open a `Reader` through `commands::blocking` on Tauri's blocking pool.
The shell's quit deadline and nonblocking telemetry forwarding document their scheduling
exceptions with `#[expect]`. Before the first successful sync,
a read with no projects reports progress or the last sync failure. The retry command wakes the
background sync thread so it can retry with the same writer. Commands that write, such as a
change the user makes in settings, hand the change to that thread, which runs it on the engine
holding the writer before its next sync and answers with the result; while the app does not hold
the writer (`catch sync` holds it, or the store cannot be opened) they fail at once and say why.

### 2. Events say "changed", commands carry data

`DataChanged` carries change categories (`catch_domain::Changes`) and caller-supplied write
receipts. The engine's background writer tells the shell through `Shell::changed` or
`Shell::edits_changed` and the shell emits the event. One event can name several categories:

- `sync`: the sync state, its progress or when it last finished; every state the writer publishes.
- `data`: what the archive and the index hold. A sync batch is reported only once it archived
  records, so its progress names it: the first batch of a sync, then at most one every five
  seconds, since each announcement makes the app read again what it shows of the conversations,
  which on a large first import competes with the import. Batches in between show with the next
  announcement or the end of the sync. A finished sync names it when it wrote anything
  (`SyncReport::changed`, from the writer's count of changed rows), a failed one always, since it
  may have written batches first; the writer names it when it opens, since opening can create,
  migrate or restore the databases.
- `edits`: a change the user made through a command (`BackgroundWriter::write`).
- `chats`: a native chat turn Catch recorded starting or ending (要处理).
- `watch`: why changes to the agents' files wait for the periodic sync.
- `bodies`: local document extraction changed search results; previews and other projections stay current.

The UI reads again only the queries a change can make stale; `src/queries/changes.ts` maps each
query prefix to the changes that affect it, and a query whose last read failed is read again on any
change, since what it waited for (the first sync, the writer) comes with one. A sync that wrote
nothing therefore refreshes the sync state, not previews or conversations. An editor that waits
for fresh reads supplies a receipt with its write and waits for the reload from the batch that
echoes it. If the receipt is still missing ten seconds after the command confirms success,
the UI performs and awaits the same edits reload itself. It never repeats the write. A receipt
already received ends this deadline even if the associated reads are slow.

Long operations that need progress use a `tauri::ipc::Channel` bound to their command; large lists are paged.

### 3. Generated bindings

`tauri-specta` generates `packages/bindings/src/index.ts` from the commands and events registered
in `src-tauri/src/ipc.rs`;
`cargo xtask gen` writes it and `cargo xtask check` fails when it is stale. Exported domain types
derive `specta::Type` behind `catch-domain`'s `specta` feature; timestamps are exported as `number`
(milliseconds stay exact in a double). `tauri-specta` is a release candidate, so it and its
`specta` crates are pinned with `=`. If it stalls or breaks, the fallback is `ts-rs` (stable) for
the types plus a hand-written `invoke` wrapper per command in `src/api/tauri.ts`.

### 4. One door to the shell

Only `src/api/` imports `@tauri-apps/` packages or the bindings. The rest of the UI uses the `Api`
interface through `useApi()`. The public interface composes `ChatApi`, `ShellApi` and the core data
operations. Add a chat or shell operation to its own interface and both of its implementations.
The app selects the shell API; `--mode engine` selects the development server's, for the browser
(ADR-0013), and UI tests pass a fake that answers from their own data. Release builds reject the
engine transport and its native stand-ins with a Vite plugin, so Catch ships no sample data.

Copying goes through the same door: `Api.copyText` writes with Tauri's clipboard-manager plugin,
which writes from Rust, so a copy that first waits for a command still lands, where the WebView's
own clipboard API asks for a user gesture that has passed by then. The window may write text to the
clipboard and never read it, since it can hold whatever the user copied elsewhere.
`tauri.conf.json` enables only the `default` capability, and a test in `catch-desktop` holds both
to that.

### 5. UI layers

`src/app` composes; `src/features/<feature>` owns one feature and never imports another;
`src/widgets` holds the components and hooks several pages use that read through the API;
`src/shared` holds reusable components that only present what they are given, with no query and no
value from `src/api`; `src/lib` plain helpers. `src/queries` builds every query key and the
options of queries that only call the `Api`, for app, features and widgets, and reads only through
`src/api`. dependency-cruiser enforces the direction (app → features → widgets → shared → lib), the
feature isolation, the single door above, that every module is reachable from an entry and the
absence of cycles; oxlint and oxfmt keep code uniform.

The projects feature's conversation folder exposes `ConversationPane.tsx` and
`followups.ts`. Conversation code is independent of the board. Both can use formatting in
`src/lib/format.ts` and components in the shared layers.

### 6. Testing

Rust behaviour is tested in the core crates. The UI is tested with Vitest on a fake API and, in
Playwright, on the real engine under the packaged app's CSP in Chromium and WebKit, the browser
engines closest to WebView2 and WKWebView (ADR-0013). Chromium runs every flow on Linux for each UI
or Rust change. WebKit runs every flow on macOS for changes the CI path classifier marks
engine-sensitive (focus, scrolling, diff and composer components, the folder-access flow only macOS
runs, platform and IPC inputs) and on main, unless the merged PR already ran it on the same tree.
Input methods and native behaviour need the real app.
There are no WebDriver tests because tauri-driver does not support macOS.

### 7. Bundle identifier

Stable uses `ai.etoilee.catch` and the product name `Catch`. Dev and nightly use
`ai.etoilee.catch.dev` and `ai.etoilee.catch.nightly`, with the names `Catch Dev` and `Catch Nightly`.
The legacy internal identifier remains reserved for its own data directory. Distinct names allow side-by-side installation, while identifiers isolate OS
application state and permissions.

One app runs per profile, and a profile is its data directory: the channel's own (ADR-0001 §11)
or one selected with `CATCH_DATA_DIR`. The first launch locks `app.lock` in that directory and
listens on a loopback port it writes to `app.port` (`catch_engine::instance`); a later launch on
the same directory connects to it, so the running app shows, unminimizes and focuses its window,
and exits before it logs, opens a window, waits for the writer or runs chats. It prints a terminal
notice that an instance is running and this launch exits normally. It reports whether the wake-up
request was sent; a failed request suggests switching to the existing window manually or exiting
that instance and retrying if it is unresponsive. Debug builds also explain
the dev server's SIGTERM cleanup and how to restart development. The notice is a separate terminal
block with a red bold heading and a highlighted next step. During `pnpm dev`, the shell frames this
block for the launch script, which replays it after the CLI and its inherited output streams close.
Compiler output, cleanup diagnostics and failure exit codes are preserved. Other profiles,
other channels included, open beside it. The app keeps the lock in Tauri's resources, which
Tauri clears before it exits or restarts, so the replacement that "Install and restart" launches
finds the profile free. `tauri-plugin-single-instance` was not used because it
keys its lock by the bundle identifier alone and so cannot tell profiles apart. The writer lock
stays, because `catch sync` writes without being an app.
`pnpm tauri dev` and debug acceptance packages select dev; release packaging explicitly selects its
channel through `CATCH_RELEASE_CHANNEL`. The build checks
that the identifier and product name agree with the Rust data channel. A new bundle identifier requires a fresh
installation. On macOS the user may need to grant permissions again.

### 8. A content process that ends

React error boundaries cannot see the WebView's content process end (WKWebView under memory
pressure, a crashed WebView2 renderer); the window just goes blank. The shell reloads the page at
most three times a minute, records `ui.process_ended`, and after that asks the user, in a native
dialog, to reload or quit; endings while that question is open add no second one. Quitting there
stops conversations and sync first, as the close button does, and the page is reloaded either way
so it can show that quit's question, progress or failure. When the page is reloaded, a quit
question the ended page had shown waits for a reader again under the original deadline, so a page that
keeps ending cannot hold Catch open, while no deadline runs as the recovery dialog waits for a choice;
after a stop Catch could not confirm, quitting from the dialog quits anyway (the page that offers
「仍然退出」 cannot stay up). The page words the dialog, as it words everything
([user-facing text](../ARCHITECTURE.md#user-facing-text)): the dialog is needed when the page cannot
run, so the page hands the shell its title, message and buttons in the UI's language as it starts
and whenever the language changes (`set_recovery_text`), and the shell shows the words it received
last, or English before any page has loaded. The dialog
belongs to Catch's window, a sheet on macOS and an owned task dialog on Windows: without a parent,
macOS shows it as a system alert from another process, which can stay out of sight of the blank
window. On macOS the shell replaces Tauri's own reload, which has no limit, through
`Builder::on_web_content_process_terminate`. On Windows Tauri does nothing, so the shell registers
WebView2's `ProcessFailed` on the controller and handles an exited main-frame renderer; this COM
call is the workspace's only `unsafe` code, allowed in that one function (`unsafe_code` is denied,
not forbidden, for it).

## Open items

- Real-device checks of Tauri on macOS and Windows (memory after closing the window, window open
  time, input methods and previews in both WebViews).
- Final brand assets. Catch has one brand everywhere; until final assets exist, the icons are the
  Electron app's (`desktop/Catch.iconset` on `archive/electron-v0.62.5`).
