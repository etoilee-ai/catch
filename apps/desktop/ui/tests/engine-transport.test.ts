import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "../src/api/engine";

afterEach(() => vi.unstubAllGlobals());

it("sends the reviewed maintenance plan using the shared camelCase IPC arguments", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(new Response(JSON.stringify({ ok: { failure: null, detail: null } })));
  vi.stubGlobal("fetch", fetch);
  await api.chatUpdateCli("codex", "reviewed-plan");
  const [url, init] = fetch.mock.calls[0]!;
  expect(url).toBe("/__engine/api/chatUpdateCli");
  expect(JSON.parse(init?.body as string)).toEqual({ agent: "codex", planId: "reviewed-plan" });
});

describe("engine preview transport", () => {
  it("reads the fixture home and preserves the engine's error", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ ok: "/Users/preview" })));
    vi.stubGlobal("fetch", fetch);
    await expect(api.homeDir()).resolves.toBe("/Users/preview");
    expect(fetch).toHaveBeenCalledWith("/__engine/api/homeDir", expect.objectContaining({ method: "POST" }));
    const error = { kind: "no_data_yet" };
    fetch.mockResolvedValue(new Response(JSON.stringify({ error })));
    await expect(api.listProjects()).rejects.toEqual(error);
  });

  it.each([null, [], 4, {}, { ok: 1, error: "ambiguous" }])("rejects invalid envelopes: %j", async (body) => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(JSON.stringify(body))),
    );
    await expect(api.homeDir()).rejects.toThrow("invalid response");
  });

  it("reports HTTP failures even when the response body is not JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response("not found", { status: 404 })),
    );
    await expect(api.homeDir()).rejects.toThrow("HTTP 404");
  });
});

it("sends project edits to the engine and hears their receipts in its events", async () => {
  const events = new EventTarget();
  const close = vi.fn<() => void>();
  vi.stubGlobal(
    "EventSource",
    class {
      addEventListener = events.addEventListener.bind(events);
      close = close;
    },
  );
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ ok: null }))));
  vi.stubGlobal("fetch", fetch);
  const onChange = vi.fn<Parameters<typeof api.onDataChanged>[0]>();
  const subscribing = api.onDataChanged(onChange);
  events.dispatchEvent(new Event("open"));
  const stop = await subscribing;
  try {
    await api.mergeProject("/from", "/into", "merge-receipt");
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("/__engine/api/mergeProject");
    expect(JSON.parse(init?.body as string)).toEqual({
      projectId: "/from",
      into: "/into",
      editReceipt: "merge-receipt",
    });
    events.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ changes: { edits: true }, receipts: ["merge-receipt"] }),
      }),
    );
    expect(onChange).toHaveBeenCalledWith({ edits: true }, ["merge-receipt"]);
    // Announcements made while the stream was down are not replayed: a reconnect reads everything.
    events.dispatchEvent(new Event("open"));
    expect(onChange).toHaveBeenLastCalledWith(
      { sync: true, data: true, edits: true, chats: true, watch: true, bodies: true },
      [],
    );
  } finally {
    stop();
  }
  expect(close).toHaveBeenCalledOnce();
  onChange.mockClear();
  await api.unmergeProject("/from", "after-cleanup");
  expect(onChange).not.toHaveBeenCalled();
});

it("sends an edit only once the events stream is open, so its receipt is heard", async () => {
  const events = new EventTarget();
  vi.stubGlobal(
    "EventSource",
    class {
      addEventListener = events.addEventListener.bind(events);
      close = vi.fn<() => void>();
    },
  );
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ ok: null }))));
  vi.stubGlobal("fetch", fetch);
  const subscribing = api.onDataChanged(() => {});
  const editing = api.changeProject("/p", [{ kind: "hidden", value: true }], "r1");
  await Promise.resolve();
  expect(fetch).not.toHaveBeenCalled();
  events.dispatchEvent(new Event("open"));
  const stop = await subscribing;
  await editing;
  expect(fetch).toHaveBeenCalledWith(
    "/__engine/api/changeProject",
    expect.objectContaining({ method: "POST" }),
  );
  stop();
});

describe("a dropped events stream", () => {
  const EVERYTHING = { sync: true, data: true, edits: true, chats: true, watch: true, bodies: true };

  function stream() {
    const events = new EventTarget();
    vi.stubGlobal(
      "EventSource",
      class {
        addEventListener = events.addEventListener.bind(events);
        close = vi.fn<() => void>();
      },
    );
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ ok: null }))));
    vi.stubGlobal("fetch", fetch);
    const emit = (type: string) => events.dispatchEvent(new Event(type));
    const announce = (receipts: string[]) =>
      events.dispatchEvent(
        new MessageEvent("message", { data: JSON.stringify({ changes: { edits: true }, receipts }) }),
      );
    return { fetch, emit, announce };
  }

  async function subscribed(onChange: Parameters<typeof api.onDataChanged>[0]) {
    const { fetch, emit, announce } = stream();
    const subscribing = api.onDataChanged(onChange);
    emit("open");
    return { fetch, emit, announce, stop: await subscribing };
  }

  afterEach(() => vi.useRealTimers());

  it("holds new edits until it reconnects", async () => {
    const onChange = vi.fn<Parameters<typeof api.onDataChanged>[0]>();
    const { fetch, emit, stop } = await subscribed(onChange);
    emit("error");
    const editing = api.changeProject("/p", [{ kind: "hidden", value: true }], "held");
    await Promise.resolve();
    expect(fetch).not.toHaveBeenCalled();
    emit("open");
    await editing;
    expect(fetch).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenCalledWith(EVERYTHING, []);
    stop();
  });

  it("lets go of an edit written before the drop whose announcement was lost", async () => {
    const onChange = vi.fn<Parameters<typeof api.onDataChanged>[0]>();
    const { emit, stop } = await subscribed(onChange);
    await api.changeProject("/p", [{ kind: "hidden", value: true }], "lost");
    emit("error");
    emit("open");
    expect(onChange).toHaveBeenLastCalledWith(EVERYTHING, ["lost"]);
    stop();
  });

  it("does not let go twice of an edit whose announcement came first", async () => {
    const onChange = vi.fn<Parameters<typeof api.onDataChanged>[0]>();
    const { fetch, emit, announce, stop } = await subscribed(onChange);
    let answer: (response: Response) => void = () => {};
    fetch.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const editing = api.changeProject("/p", [{ kind: "hidden", value: true }], "early");
    await Promise.resolve();
    announce(["early"]);
    answer(new Response(JSON.stringify({ ok: null })));
    await editing;
    emit("error");
    emit("open");
    expect(onChange).toHaveBeenLastCalledWith(EVERYTHING, []);
    stop();
  });

  it("reads again for an edit written while the stream was away", async () => {
    const onChange = vi.fn<Parameters<typeof api.onDataChanged>[0]>();
    const { fetch, emit, stop } = await subscribed(onChange);
    let answer: (response: Response) => void = () => {};
    fetch.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const editing = api.changeProject("/p", [{ kind: "hidden", value: true }], "during");
    await Promise.resolve();
    emit("error");
    answer(new Response(JSON.stringify({ ok: null })));
    await editing;
    expect(onChange).toHaveBeenLastCalledWith(EVERYTHING, ["during"]);
    emit("open");
    stop();
  });

  it("lets edits go after a while when the server stays away", async () => {
    vi.useFakeTimers();
    const onChange = vi.fn<Parameters<typeof api.onDataChanged>[0]>();
    const { fetch, emit, stop } = await subscribed(onChange);
    await api.changeProject("/p", [{ kind: "hidden", value: true }], "stranded");
    emit("error");
    const later = api.changeProject("/p", [{ kind: "hidden", value: false }], "later");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onChange).toHaveBeenCalledWith(EVERYTHING, ["stranded"]);
    await later;
    expect(fetch).toHaveBeenCalledTimes(2);
    stop();
  });
});
