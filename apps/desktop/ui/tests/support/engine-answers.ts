// What the engine answers after a write, which a test states for the fake API (ADR-0013).
// Each test says what moved, and `data` changes once the write lands, as the engine's next reads
// would answer; the rules themselves are the engine's and e2e-engine runs them.
import type { Api } from "../../src/api";
import type { ChatSnapshot } from "../../src/api/chat-api";
import type { FakeApi } from "./fakeApi";
import type { FakeData } from "./fakeData";

type Method = Exclude<keyof Api, "updates" | "samplePreview">;
type Call<M extends Method> = Api[M] extends (...args: infer A) => unknown ? A : never;

/**
 * `api` whose `method` also runs `then` with its arguments when the call goes ahead, before it
 * answers and announces itself, so its answer and the reads it starts see the engine's answers. Any
 * method works: a write (`mergeProject`), a chat action (`chatCancel`, then the next snapshot in
 * `data.runtimes`) or a shell call. A call the fake refuses up front (`data.writeFailure`,
 * `data.chatFailure`) never runs `then`; a failure the fake finds while answering (no runtime for
 * `chatOpen`, an answer the test did not give) comes after it. A method the test overrode runs
 * `then` once it answered. Wrapping a method twice runs the outer `then` first only when the method
 * consumes the fake's queued hooks. Otherwise, including overrides, callbacks run after a successful
 * answer, inner first. The other fields of `api`, such as the fake's `calls` and its live `updates`, stay.
 */
export function afterWrite<A extends Api, M extends Method>(
  api: A,
  method: M,
  then: (...args: Call<M>) => void,
): A {
  const call = api[method] as (...args: Call<M>) => unknown;
  const fake = api as Partial<FakeApi>;
  const wrapped = async (...args: Call<M>) => {
    let ran = false;
    const run = () => {
      ran = true;
      then(...args);
    };
    fake.queueHook?.(run);
    let answered: unknown;
    try {
      answered = call(...args);
    } finally {
      // The fake's write or chat action took the hook as it started; an override did not.
      fake.dropHook?.(run);
    }
    const value = await answered;
    if (!ran) run();
    return value;
  };
  const wrappedApi = Object.create(Object.getPrototypeOf(api), Object.getOwnPropertyDescriptors(api)) as A;
  Object.defineProperty(wrappedApi, method, { value: wrapped, enumerable: true, writable: true });
  return wrappedApi;
}

/** Puts `next` in place of the runtime with its id, as catch-chat's next snapshot would be. */
export function nextSnapshot(data: { runtimes?: ChatSnapshot[] }, next: ChatSnapshot) {
  data.runtimes = (data.runtimes ?? []).map((each) => (each.runtime_id === next.runtime_id ? next : each));
}

/** Shows the conversations `which` picks in project `to`, as the engine's lists would. */
export function moveSessions(
  data: FakeData,
  to: string,
  which: (session: FakeData["sessions"][number]) => boolean,
) {
  data.sessions = data.sessions.map((session) => (which(session) ? { ...session, project_id: to } : session));
}

/** A copy of `data` whose sessions a test can move without changing the shared data. */
export function own(data: FakeData): FakeData {
  return { ...data, sessions: [...data.sessions], projects: [...data.projects] };
}
