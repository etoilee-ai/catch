# Writing a UI test on the fake API

`createFakeApi(data, overrides?)` (`fakeApi.ts`) answers each `Api` method from a field of `data`
(`fakeData.ts`), read when the method is called. It applies no engine rule: no hidden, archived,
merge, order, count, purpose, search, activity or chat-turn logic. It only looks up by key:
sessions by project id and agent, history by agent and session id, preview by path, runtime by id.
The rules are tested in Rust and run on the real engine in `e2e-engine` (ADR-0013). A UI test
states the engine's answer and checks how the UI reacts to it.

## Writing one

1. Render with `renderApp(data)`, which runs the app on `createFakeApi(data)`, or pass
   `createFakeApi(data, overrides)` when a method needs a stand-in of its own. Build tool details
   with `chatDetail` / `detailReader` from `./support/chatDetail`.
2. State every answer the screen needs in `data`:
   - **Lists and order**: `projects` is answered as given; reorder it or set `last_activity`
     yourself. `listSessions` filters `sessions` by project and agent only; for archived or hidden
     conversations give `sessionPage`.
   - **Purposes and overviews**: `overviews[projectId]`, including `purpose` with its `source`.
   - **Answers that depend on arguments** (`projectActivity`, `sessionSpans`, `search`,
     `searchArtifacts`, `searchConversations`, `projectContext`, `sessionContext`, `todayConversations`, `handoff`,
     `steer`, `redacted`): a value, or a function of the call's arguments. `HomePage.test.tsx`'s
     `byRange` tells the chart's ranges apart by their first span. `fixture.ts` has
     `searchResults` and `highlights` for search answers.
   - **After a write or a chat action**: wrap the fake with `afterWrite(api, method, then)`
     (`engine-answers.ts`); `then` changes `data` before the call announces itself, so the reads it
     starts see the engine's next answer. Writes announce `{ edits: true }` with their receipt; chat
     actions announce `ChatChanged`. `nextSnapshot(data, snapshot)` replaces a runtime.
     Examples: `ExcludedDirs.test.tsx` (`excludeDir` with a stated `excluded` answer),
     `ActionFeedback.test.tsx` (`chatCancel`, `chatClose`, `retrySync`).
   - **Live chat**: put the connection in `runtimes`, from `readyRuntime(sessionId, fields)` or
     `liveTurn` in `fixture.ts`; `chatOpen` answers the runtime of that conversation.
   - **Native calls**: `clipboard`, `tracked`, `pickedDirectory`, `quitStatus`, `telemetry`,
     `copyFailure`. A shell answer with a side effect (a failed quit) is an override.
   - **Failures**: `failure` rejects reads, `writeFailure` rejects writes, `chatFailure` chat calls;
     a single method's rejection or held promise is an `overrides` entry.
3. Keep the test saying something: assert the call's arguments (`api.callsOf("excludeDir")`) and
   the UI's reaction to the stated answer, not only text the test itself wrote into the answer.
   A test that only checked a mock rule (as `StreamingEntryApi.test.ts` did) is deleted, with the
   Rust or e2e-engine test that holds the rule named in the commit.
4. Run the file, `pnpm exec tsc --noEmit -p tsconfig.json`, and commit the file on its own.

`announce(changes)` and `announceChat()` on the fake tell the app what changed, as a sync or
another process would; `announcing` in `renderApp.tsx` is not needed with the fake.

Never add a predicate over content to the fake. If many files need the same answer, add a fixture
helper beside `testData` instead.
