import { afterEach, expect, it, vi } from "vitest";
import { api } from "../src/api/engine";

const EVERYTHING = { sync: true, data: true, edits: true, chats: true, watch: true, bodies: true };
const stops: Array<() => void> = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup() {
  vi.useFakeTimers();
  const streams: Stream[] = [];
  class Stream extends EventTarget {
    static CLOSED = 2;
    readyState = 0;
    close = vi.fn<() => void>(() => {
      this.readyState = 2;
    });
    constructor() {
      super();
      streams.push(this);
    }
    emit(type: "open" | "error", state = type === "open" ? 1 : 2) {
      this.readyState = state;
      this.dispatchEvent(new Event(type));
    }
  }
  vi.stubGlobal("EventSource", Stream);
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(async () => new Response(JSON.stringify({ ok: null })));
  vi.stubGlobal("fetch", fetch);
  return { streams, fetch };
}

it("keeps recovery alive when a cancelled mount cleans up after the next mount subscribes", async () => {
  const { streams } = setup();
  const first = api.onDataChanged(vi.fn<Parameters<typeof api.onDataChanged>[0]>());
  const onChange = vi.fn<Parameters<typeof api.onDataChanged>[0]>();
  const second = api.onDataChanged(onChange);
  for (const stream of streams) stream.emit("open");
  (await first)();
  stops.push(await second);
  await api.changeProject("/p", [], "lost");
  const live = streams.at(-1)!;
  live.emit("error", 0);
  live.emit("open");
  expect(onChange).toHaveBeenCalledWith(EVERYTHING, ["lost"]);
});

it("settles initial connection failure and delivers successful writes without an open stream", async () => {
  const { streams, fetch } = setup();
  const onChange = vi.fn<Parameters<typeof api.onDataChanged>[0]>();
  let settled = false;
  void api.onDataChanged(onChange).then((stop) => {
    stops.push(stop);
    settled = true;
  });
  streams[0]!.emit("error");
  const editing = api.changeProject("/p", [], "initial");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(settled).toBe(true);
  await editing;
  expect(fetch).toHaveBeenCalledOnce();
  expect(onChange).toHaveBeenCalledWith(EVERYTHING, ["initial"]);
});

it("recovers receipts for every successful write after the reconnect timeout", async () => {
  const { streams } = setup();
  const onChange = vi.fn<Parameters<typeof api.onDataChanged>[0]>();
  const subscribing = api.onDataChanged(onChange);
  streams[0]!.emit("open");
  stops.push(await subscribing);
  streams[0]!.emit("error");
  await vi.advanceTimersByTimeAsync(10_000);
  for (const receipt of ["after-timeout", "later"]) {
    await api.changeProject("/p", [], receipt);
    expect(onChange).toHaveBeenCalledWith(EVERYTHING, [receipt]);
  }
});

it("replaces a permanently closed stream and stops retrying after unsubscribe", async () => {
  const { streams } = setup();
  const onChange = vi.fn<Parameters<typeof api.onDataChanged>[0]>();
  const subscribing = api.onDataChanged(onChange);
  streams[0]!.emit("open");
  const stop = await subscribing;
  stops.push(stop);
  streams[0]!.emit("error");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(streams.length).toBeGreaterThan(1);
  const live = streams.at(-1)!;
  live.emit("open");
  expect(onChange).toHaveBeenCalledWith(EVERYTHING, []);
  live.emit("error");
  stop();
  const count = streams.length;
  await vi.advanceTimersByTimeAsync(20_000);
  expect(streams).toHaveLength(count);
  expect(live.close).toHaveBeenCalled();
});

it("delivers an in-flight write's recovery to the replacement subscription", async () => {
  const { streams, fetch } = setup();
  const first = api.onDataChanged(vi.fn<Parameters<typeof api.onDataChanged>[0]>());
  streams[0]!.emit("open");
  const stopFirst = await first;
  stops.push(stopFirst);
  let answer: (response: Response) => void = () => {};
  fetch.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
  const editing = api.changeProject("/p", [], "remounted");
  await Promise.resolve();
  const onChange = vi.fn<Parameters<typeof api.onDataChanged>[0]>();
  const second = api.onDataChanged(onChange);
  streams[1]!.emit("open");
  stops.push(await second);
  stopFirst();
  answer(new Response(JSON.stringify({ ok: null })));
  await editing;
  expect(onChange).toHaveBeenCalledWith(EVERYTHING, ["remounted"]);
});

it("preserves HTTP errors after initial stream failure instead of hanging", async () => {
  const { streams, fetch } = setup();
  const onChange = vi.fn<Parameters<typeof api.onDataChanged>[0]>();
  const subscribing = api.onDataChanged(onChange);
  streams[0]!.emit("error");
  fetch.mockResolvedValue(new Response("unavailable", { status: 502 }));
  const editing = api.changeProject("/p", [], "failed").catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(10_000);
  stops.push(await subscribing);
  expect(await editing).toEqual(new Error("Engine read changeProject: HTTP 502"));
  expect(onChange).not.toHaveBeenCalledWith(EVERYTHING, ["failed"]);
});

it.each([false, true])(
  "recovers a write started offline when the stream opens before its answer (announced: %s)",
  async (announced) => {
    const { streams, fetch } = setup();
    const onChange = vi.fn<Parameters<typeof api.onDataChanged>[0]>();
    const subscribing = api.onDataChanged(onChange);
    await vi.advanceTimersByTimeAsync(10_000);
    stops.push(await subscribing);
    let answer: (response: Response) => void = () => {};
    fetch.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const editing = api.changeProject("/p", [], "offline");
    await Promise.resolve();
    streams[0]!.emit("open");
    onChange.mockClear();
    if (announced) {
      streams[0]!.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({ changes: { edits: true }, receipts: ["offline"] }),
        }),
      );
    }
    answer(new Response(JSON.stringify({ ok: null })));
    await editing;
    expect(onChange).toHaveBeenCalledExactlyOnceWith(announced ? { edits: true } : EVERYTHING, ["offline"]);
  },
);

it("refreshes on a delayed first open even when no error event preceded it", async () => {
  const { streams } = setup();
  const onChange = vi.fn<Parameters<typeof api.onDataChanged>[0]>();
  const subscribing = api.onDataChanged(onChange);
  await vi.advanceTimersByTimeAsync(10_000);
  stops.push(await subscribing);
  onChange.mockClear();
  streams[0]!.emit("open");
  expect(onChange).toHaveBeenCalledWith(EVERYTHING, []);
});
