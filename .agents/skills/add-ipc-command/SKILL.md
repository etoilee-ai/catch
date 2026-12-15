---
name: add-ipc-command
description: Add or change a desktop command end to end — the engine or store use case, the thin Tauri command, generated TypeScript bindings, the src/api wrapper, its answers in the engine preview and the tests' fake API, and the UI query — without breaking the layers. Use whenever the desktop UI needs new data or a new action from Rust.
---

# Adding a desktop command

Read `apps/desktop/AGENTS.md` and ADR-0002 first. The order matters: the core first, the UI last.

1. **Use case.** Put the logic where the data lives: a typed query in `catch-store` (`Reader`) or a
   use case in `catch-engine`, or the native-chat action in `catch-chat`. Test it there. A type the
   UI receives lives in `catch-domain` and derives `specta::Type` behind the `specta` feature
   (`cfg_attr`); export `i64` timestamps with
   `#[cfg_attr(feature = "specta", specta(type = Option<f64>))]`.
2. **Command.** In `apps/desktop/src-tauri/src/commands.rs`, or the `commands/` module of its
   responsibility (`commands/context.rs` for Markdown written for other agents), add a
   `#[tauri::command] #[specta::specta]` function that only forwards, by kind of operation:
   - a query of stored data goes through the `read` helper (blocking task, `NoDataYet` before the
     first sync);
   - an edit that persists goes to the background sync's writer (`commands::write`, or
     `BackgroundWriter::submit` naming what else the change touches), never a second `Writer`;
   - a live chat action (prompt, steer, cancel, close) forwards straight to `catch-chat`'s `Chats`
     in `chat_commands.rs`, like `chat_cancel`: it must not depend on the database being writable.

   Register it with its group in `src-tauri/src/ipc.rs`. A reason the core
   decides travels as a code (`CommandError` or a `catch-domain` type) that `src/api/errors.ts`
   words, never as a sentence.
3. **Bindings.** `cargo xtask gen`, then commit `packages/bindings/src/index.ts`.
4. **Api.** Add the method in `ui/src/api/`: `chat-api.ts` and `chat-tauri.ts` for native chat,
   `shell-api.ts` and `shell-tauri.ts` for window, system and general settings operations, `api.ts`
   and `tauri.ts` for the remaining data operations. The Tauri implementation calls the generated
   command. Forward it in `src/api/engine.ts` (and the dev server's method table) when catch-dev-server
   can answer it, else give it a stand-in in `preview-native.ts`; give the tests' fake API
   (`ui/tests/support/fake*.ts`) an answer read from the test's data, with no rule.
5. **UI.** A query gets its key in `src/queries`, with `queryOptions` there when it depends only
   on the `Api`; a feature reads it through TanStack Query. If a `Changes` category (`sync`,
   `data`, `edits`, `chats`, `watch`) can make it stale, add its prefix and those categories to
   `src/queries/changes.ts`, and `DataChanged` reloads it; live chat snapshots refresh on
   `ChatChanged` instead. An action is called through `useApi()` directly, like `chatCancel` and
   `chatClose` in `ConversationPane.tsx`, or through a mutation when the UI shows its pending
   state. Do not add polling. Show progress while pending, the reason and a retry on failure
   (the system's words behind 「详情」, as `apps/desktop/AGENTS.md` describes), and an empty state
   only after a successful read.
6. **Check.** `cargo xtask check --base origin/main` and `pnpm --filter @catch/desktop-ui check`;
   add a Vitest case on the fake API for any new state the user can see, and an `e2e-engine` step
   when the flow changes.
