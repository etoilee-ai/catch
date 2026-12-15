import type { Api, Changes } from "./api";
import { RETRY_MS } from "./engine-retry";

const EVENTS = "/__engine/events";
const EVERYTHING: Changes = { sync: true, data: true, edits: true, chats: true, watch: true, bodies: true };
const RECONNECT_WAIT_MS = 10_000;

/** Each subscription owns its stream: delayed StrictMode cleanup cannot reset the next mount. */
export function connect(onChange: Parameters<Api["onDataChanged"]>[0]) {
  let events: EventSource;
  let stopped = false;
  let release = (): void => {};
  let giveUp: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const state = {
    connected: false,
    drops: 0,
    listening: Promise.resolve(),
    pending: new Set<string>(),
    unheard: new Set<string>(),
    heard: new Set<string>(),
    catchUp: (receipts: string[]) => {
      if (!stopped) onChange(EVERYTHING, receipts);
    },
    stop: () => {
      stopped = true;
      clearTimeout(giveUp);
      clearTimeout(retry);
      release();
      state.pending.clear();
      state.unheard.clear();
      state.heard.clear();
      events.close();
    },
  };
  const resume = () => {
    clearTimeout(giveUp);
    giveUp = undefined;
    const receipts = [...state.unheard];
    state.unheard.clear();
    state.catchUp(receipts);
    release();
  };
  const pause = () => {
    state.listening = new Promise((resolve) => (release = resolve));
    // Bound the initial handshake too, including a request that never opens or reports an error.
    giveUp = setTimeout(resume, RECONNECT_WAIT_MS);
  };
  const start = () => {
    const source = new EventSource(EVENTS);
    events = source;
    source.addEventListener("open", () => {
      if (stopped || events !== source) return;
      state.connected = true;
      // Even the first connection can miss changes while its handshake waits or times out.
      resume();
    });
    source.addEventListener("error", () => {
      if (stopped || events !== source) return;
      state.drops += 1;
      if (state.connected) pause();
      state.connected = false;
      // A non-200 response closes EventSource permanently; the browser will not retry it.
      if (source.readyState === EventSource.CLOSED && retry === undefined) {
        retry = setTimeout(() => {
          retry = undefined;
          source.close();
          start();
        }, RETRY_MS);
      }
    });
    source.addEventListener("message", (event: MessageEvent<string>) => {
      if (stopped || events !== source) return;
      const { changes, receipts } = JSON.parse(event.data) as { changes: Changes; receipts: string[] };
      for (const receipt of receipts) {
        if (!state.unheard.delete(receipt) && state.pending.has(receipt)) state.heard.add(receipt);
      }
      onChange(changes, receipts);
    });
  };
  pause();
  start();
  return state;
}

/**
 * Calls `onChange` for each `chat` event the server sends, as the desktop emits `ChatChanged`, and
 * once more whenever the stream opens again, since changes made while it was away are not replayed.
 */
export function listenToChats(onChange: () => void): () => void {
  let stopped = false;
  let events: EventSource;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const start = () => {
    const source = new EventSource(EVENTS);
    events = source;
    source.addEventListener("open", () => {
      if (!stopped && events === source) onChange();
    });
    source.addEventListener("chat", () => {
      if (!stopped && events === source) onChange();
    });
    source.addEventListener("error", () => {
      if (stopped || events !== source || source.readyState !== EventSource.CLOSED || retry !== undefined)
        return;
      retry = setTimeout(() => {
        retry = undefined;
        start();
      }, RETRY_MS);
    });
  };
  start();
  return () => {
    stopped = true;
    clearTimeout(retry);
    events.close();
  };
}
