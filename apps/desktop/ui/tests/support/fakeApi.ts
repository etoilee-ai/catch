// The API UI tests render on. It answers each method from a field of the test's data, read at call
// time, and applies no engine rule: no hidden, archived, merge, order, count, purpose, search,
// activity or chat-turn logic. Its only work is a lookup by key (sessions by project id and agent,
// history by agent and session id, preview by path, runtime by id). The engine's rules are tested
// in Rust and run in the browser on the real engine (e2e-engine, ADR-0013); a UI test states the
// answer it needs, and changes `data` after a write with `afterWrite` (engine-answers.ts).
// Reviewers: refuse any predicate over content here. How to move a test onto it: README.md.
import type { Api, Changes } from "../../src/api";
import { fakeChat } from "./fakeChat";
import type { FakeData } from "./fakeData";
import { fakeNative } from "./fakeNative";
import { fakeReads } from "./fakeReads";
import { fakeWrites } from "./fakeWrites";

export type { Answer, FakeData } from "./fakeData";

/** A call the app made, in order. */
export interface FakeCall {
  method: keyof Api;
  args: unknown[];
}

export interface FakeApi extends Api {
  calls: FakeCall[];
  /** The arguments of each call of `method`, in order. */
  callsOf<M extends keyof Api>(method: M): Api[M] extends (...args: infer A) => unknown ? A[] : never;
  /** Tells the app what changed, as the shell does after a sync or another process's write. */
  announce(changes: Partial<Changes>, receipts?: readonly string[]): void;
  /** Tells the app a live chat changed, as the shell's `ChatChanged` does. */
  announceChat(): void;
  /**
   * Runs `hook` when the next write or chat action goes ahead, before it answers and announces
   * itself; a call the fake refuses up front drops it. Hooks queued for one call run in the order
   * they were queued. `afterWrite` uses this, and `dropHook` once its call has started.
   */
  queueHook(hook: () => void): void;
  dropHook(hook: () => void): void;
}

/** What the method groups share: the data, and how a read, a write and a chat action answer. */
export interface FakeContext {
  data: FakeData;
  /** Rejects with `data.failure` when set, else resolves to the value. */
  read<T>(value: () => T | Promise<T>): Promise<T>;
  /** Rejects with `data.writeFailure` when set; otherwise answers and announces `{ edits: true }`. */
  write<T>(answer: () => T | Promise<T>, receipt?: string): Promise<T>;
  /** Rejects with `data.chatFailure` when set; otherwise answers and announces `ChatChanged`. */
  chatAction<T>(answer: () => T | Promise<T>): Promise<T>;
  announce(changes: Partial<Changes>, receipts?: readonly string[]): void;
  announceChat(): void;
  queueHook(hook: () => void): void;
  dropHook(hook: () => void): void;
  /** The hooks `afterWrite` left for the call that starts now, which runs them if it goes ahead. */
  takeHook(): (() => void) | undefined;
  onDataChanged: Api["onDataChanged"];
  onChatChanged: Api["onChatChanged"];
}

const NONE: Changes = { sync: false, data: false, edits: false, chats: false, watch: false, bodies: false };

function createContext(data: FakeData): FakeContext {
  const dataListeners = new Set<(changes: Changes, receipts?: readonly string[]) => void>();
  const chatListeners = new Set<() => void>();
  const announce = (changes: Partial<Changes>, receipts: readonly string[] = []) => {
    for (const listener of dataListeners) listener({ ...NONE, ...changes }, receipts);
  };
  const announceChat = () => {
    for (const listener of chatListeners) listener();
  };
  const chatFailed = () => (data.chatFailure === undefined ? undefined : new Error(data.chatFailure));
  // Taken as a call starts, before its first await, so it belongs to that call alone.
  let hooks: (() => void)[] = [];
  const takeHook = () => {
    const taken = hooks;
    hooks = [];
    return taken.length === 0 ? undefined : () => taken.forEach((hook) => hook());
  };
  return {
    data,
    read: async (value) => {
      if (data.failure !== undefined) throw data.failure;
      return value();
    },
    write: async (answer, receipt) => {
      const hook = takeHook();
      if (data.writeFailure !== undefined) throw data.writeFailure;
      hook?.();
      const result = await answer();
      announce({ edits: true }, receipt === undefined ? [] : [receipt]);
      return result;
    },
    chatAction: async (answer) => {
      const hook = takeHook();
      const failed = chatFailed();
      if (failed !== undefined) throw failed;
      hook?.();
      const result = await answer();
      announceChat();
      return result;
    },
    announce,
    announceChat,
    queueHook: (hook) => {
      hooks.push(hook);
    },
    dropHook: (hook) => {
      hooks = hooks.filter((each) => each !== hook);
    },
    takeHook,
    onDataChanged: async (listener) => {
      dataListeners.add(listener);
      return () => dataListeners.delete(listener);
    },
    onChatChanged: async (listener) => {
      chatListeners.add(listener);
      return () => chatListeners.delete(listener);
    },
  };
}

/**
 * The fake API over `data`, with `overrides` in place of the methods a test answers itself (a held
 * promise, a rejection). Every call, overridden or not, is recorded in `calls`.
 */
export function createFakeApi(data: FakeData, overrides: Partial<Api> = {}): FakeApi {
  const context = createContext(data);
  const methods: Omit<Api, "updates"> = {
    ...fakeNative(context),
    ...fakeReads(context),
    ...fakeWrites(context),
    ...fakeChat(context),
    onDataChanged: context.onDataChanged,
    ...overrides,
  };
  const calls: FakeCall[] = [];
  const recorded = Object.fromEntries(
    Object.entries(methods).map(([name, value]) => [
      name,
      typeof value === "function"
        ? (...args: unknown[]) => {
            calls.push({ method: name as keyof Api, args });
            return (value as (...args: unknown[]) => unknown)(...args);
          }
        : value,
    ]),
  ) as unknown as Omit<Api, "updates">;
  return {
    ...recorded,
    // The update channel is read when the app asks, like every other answer.
    get updates() {
      return "updates" in overrides ? (overrides.updates ?? null) : (data.updates ?? null);
    },
    calls,
    callsOf: ((method: keyof Api) =>
      calls.filter((call) => call.method === method).map((call) => call.args)) as FakeApi["callsOf"],
    announce: context.announce,
    announceChat: context.announceChat,
    queueHook: context.queueHook,
    dropHook: context.dropHook,
  };
}
