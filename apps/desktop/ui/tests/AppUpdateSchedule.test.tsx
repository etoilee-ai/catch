import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ApiProvider, type AppUpdate } from "../src/api";
import { useAppUpdates } from "../src/features/settings/useAppUpdates";
import { testData } from "./fixture";
import { createFakeApi } from "./support/fakeApi";

const HOUR = 60 * 60_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-10T00:00:00Z"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function start(check = vi.fn<() => Promise<AppUpdate | null>>(async () => null)) {
  const api = createFakeApi({ ...testData, updates: { check, restart: async () => {} } });
  let focus = () => {};
  const stop = vi.fn<() => void>();
  vi.spyOn(api, "onWindowFocused").mockImplementation(async (listener) => {
    focus = listener;
    return stop;
  });
  const view = renderHook(() => useAppUpdates(false), {
    wrapper: ({ children }: { children: ReactNode }) => <ApiProvider api={api}>{children}</ApiProvider>,
  });
  await act(() => vi.advanceTimersByTimeAsync(0));
  return { ...view, check, focus: () => focus(), stop };
}

it("checks on startup and hourly, and stops its timers and focus listener on unmount", async () => {
  const view = await start();
  expect(view.check).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(HOUR - 1));
  expect(view.check).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(view.check).toHaveBeenCalledTimes(2);
  view.unmount();
  expect(view.stop).toHaveBeenCalledOnce();
  await act(() => vi.advanceTimersByTimeAsync(HOUR));
  await act(async () => {
    window.dispatchEvent(new Event("online"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(view.check).toHaveBeenCalledTimes(2);
});

it.each(["native focus", "visibility", "online"])("catches up on %s only when overdue", async (event) => {
  const view = await start();
  const trigger = () => {
    if (event === "native focus") view.focus();
    else if (event === "visibility") document.dispatchEvent(new Event("visibilitychange"));
    else window.dispatchEvent(new Event("online"));
  };
  await act(async () => trigger());
  expect(view.check).toHaveBeenCalledTimes(1);
  // Sleeping advances wall time without running the renderer's timers.
  vi.setSystemTime(Date.now() + HOUR);
  await act(async () => {
    trigger();
    trigger();
  });
  expect(view.check).toHaveBeenCalledTimes(2);
});

it("catches up after sleep even when the window stays focused", async () => {
  const view = await start();
  vi.setSystemTime(Date.now() + 3 * HOUR);
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(view.check).toHaveBeenCalledTimes(2);
});

it("skips offline automatic checks without postponing the network recovery check", async () => {
  const view = await start();
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await act(() => vi.advanceTimersByTimeAsync(HOUR));
  expect(view.check).toHaveBeenCalledTimes(1);
  online.mockReturnValue(true);
  await act(async () => window.dispatchEvent(new Event("online")));
  expect(view.check).toHaveBeenCalledTimes(2);
});

it("allows manual checks inside the hour and uses them for the automatic deadline", async () => {
  const view = await start();
  await act(() => vi.advanceTimersByTimeAsync(HOUR / 2));
  await act(async () => view.result.current.check());
  expect(view.check).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(HOUR / 2));
  expect(view.check).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(HOUR / 2));
  expect(view.check).toHaveBeenCalledTimes(3);
});

it("keeps automatic failures silent and throttles recovery events until the next hour", async () => {
  const view = await start(
    vi.fn<() => Promise<AppUpdate | null>>(async () => {
      throw new Error("offline");
    }),
  );
  expect(view.result.current.state.kind).toBe("idle");
  await act(async () => view.focus());
  expect(view.check).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() + HOUR);
  await act(async () => view.focus());
  expect(view.check).toHaveBeenCalledTimes(2);
  expect(view.result.current.state.kind).toBe("idle");
});

it("does not overlap checks when a request is still pending after the deadline", async () => {
  let finish!: (update: AppUpdate | null) => void;
  const view = await start(
    vi.fn<() => Promise<AppUpdate | null>>(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    ),
  );
  vi.setSystemTime(Date.now() + HOUR);
  await act(async () => {
    view.focus();
    window.dispatchEvent(new Event("online"));
    view.result.current.check();
  });
  expect(view.check).toHaveBeenCalledOnce();
  await act(async () => finish(null));
  await act(async () => view.focus());
  expect(view.check).toHaveBeenCalledTimes(2);
  await act(async () => finish(null));
});

it("downloads an available update once without installing or rechecking automatically", async () => {
  const download = vi.fn<() => Promise<void>>(async () => {});
  const install = vi.fn<() => Promise<void>>(async () => {});
  const view = await start(
    vi.fn(async () => ({ version: "1.0.0", notes: "", download, install, close: async () => {} })),
  );
  await act(() => vi.advanceTimersByTimeAsync(HOUR));
  await act(async () => {
    view.focus();
    window.dispatchEvent(new Event("online"));
  });
  expect(view.check).toHaveBeenCalledOnce();
  expect(download).toHaveBeenCalledOnce();
  expect(view.result.current.state.kind).toBe("downloaded");
  expect(install).not.toHaveBeenCalled();
});
