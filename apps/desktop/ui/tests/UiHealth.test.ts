import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { Api } from "../src/api";
import { createUiHealth, observeRendererFailures } from "../src/app/ui-health";

let root: HTMLElement;
let health: ReturnType<typeof createUiHealth>;
let report: ReturnType<typeof vi.fn<Api["reportUiHealth"]>>;

beforeEach(() => {
  vi.useFakeTimers();
  root = document.createElement("div");
  root.innerHTML = '<main data-catch-view="main">Fixture conversation</main>';
  document.body.append(root);
  vi.spyOn(root.firstElementChild!, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 200,
    bottom: 100,
    width: 200,
    height: 100,
    toJSON: () => ({}),
  });
  report = vi.fn<Api["reportUiHealth"]>().mockResolvedValue(undefined);
  health = createUiHealth({ reportUiHealth: report }, root);
});

afterEach(() => {
  health.dispose();
  root.remove();
  vi.useRealTimers();
});

test("a committed view and a later renderer turn after sync are separate observations", async () => {
  health.observe(true, false);
  expect(report).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(40);
  expect(report.mock.calls).toEqual([["ready", null]]);
  await vi.advanceTimersByTimeAsync(6_000);
  expect(report).toHaveBeenCalledTimes(1);
  health.observe(true, true);
  await vi.advanceTimersByTimeAsync(5_040);
  expect(report.mock.calls).toEqual([
    ["ready", null],
    ["responsive", null],
  ]);
});

test.each(["spinner", "error"])("a %s is not successful rendering", async (kind) => {
  if (kind === "spinner") root.firstElementChild!.setAttribute("aria-busy", "true");
  else root.firstElementChild!.innerHTML = '<p role="alert">Fixture failure</p>';
  health.observe(true, true);
  await vi.advanceTimersByTimeAsync(6_000);
  expect(report).not.toHaveBeenCalled();
});

test("caught render failures stay failed even if an error boundary mounts a fallback", async () => {
  health.observe(true, true);
  health.renderFailed();
  health.renderFailed();
  root.firstElementChild!.textContent = "Fixture fallback";
  await vi.advanceTimersByTimeAsync(6_000);
  expect(report.mock.calls).toEqual([["render_failed", null]]);
});

test.each(["view", "ancestor"])(
  "an invisible %s cannot satisfy the renderer smoke contract",
  async (kind) => {
    if (kind === "view") (root.firstElementChild as HTMLElement).style.visibility = "hidden";
    else root.style.opacity = "0";
    health.observe(true, true);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(report).not.toHaveBeenCalled();
  },
);

test("unavailable diagnostic IPC does not break rendering or become an unhandled rejection", async () => {
  report.mockRejectedValueOnce(new Error("fixture transport failure")).mockImplementation(() => {
    throw new Error("fixture transport stopped");
  });
  health.observe(true, true);
  await vi.advanceTimersByTimeAsync(6_000);
  expect(report.mock.calls).toEqual([
    ["ready", null],
    ["responsive", null],
  ]);
  expect(root.textContent).toBe("Fixture conversation");
});

test("a render failure says which page the window showed", async () => {
  health.showing("search");
  health.observe(true, true);
  await vi.advanceTimersByTimeAsync(40);
  health.showing("settings");
  health.renderFailed();
  expect(report.mock.calls).toEqual([
    ["ready", null],
    ["render_failed", "settings"],
  ]);
});

const resizeNotice = "ResizeObserver loop completed with undelivered notifications.";

test.each(["empty", "document"] as const)(
  "a browser resize notice with %s source leaves a working view healthy",
  async (source) => {
    const target = new EventTarget();
    const stop = observeRendererFailures(health.renderFailed, target);
    try {
      target.dispatchEvent(
        new ErrorEvent("error", {
          message: resizeNotice,
          filename: source === "document" ? document.URL : "",
        }),
      );
      health.observe(true, true);
      await vi.advanceTimersByTimeAsync(5_040);
      expect(report.mock.calls).toEqual([
        ["ready", null],
        ["responsive", null],
      ]);
    } finally {
      stop();
    }
  },
);

test.each([
  [
    "an exception with the notice wording",
    () => new ErrorEvent("error", { message: resizeNotice, error: new Error(resizeNotice) }),
  ],
  ["a primitive exception", () => new ErrorEvent("error", { message: resizeNotice, error: 0 })],
  [
    "an error with a script location",
    () => new ErrorEvent("error", { message: resizeNotice, filename: "fixture.js", lineno: 1 }),
  ],
  [
    "an error from another script",
    () => new ErrorEvent("error", { message: resizeNotice, filename: "fixture.js" }),
  ],
  ["an ordinary renderer error", () => new ErrorEvent("error", { message: "Fixture renderer failure" })],
  ["a resource error", () => new Event("error")],
  ["a rejected promise", () => new Event("unhandledrejection")],
] as const)("%s still fails health", async (_name, event) => {
  const target = new EventTarget();
  const stop = observeRendererFailures(health.renderFailed, target);
  try {
    target.dispatchEvent(event());
    health.observe(true, true);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(report.mock.calls).toEqual([["render_failed", null]]);
  } finally {
    stop();
  }
});

test("disposing renderer failure observation removes both event listeners", () => {
  const target = new EventTarget();
  const failed = vi.fn<() => void>();
  const stop = observeRendererFailures(failed, target);
  target.dispatchEvent(new Event("error"));
  expect(failed).toHaveBeenCalledTimes(1);
  stop();
  target.dispatchEvent(new Event("error"));
  target.dispatchEvent(new Event("unhandledrejection"));
  expect(failed).toHaveBeenCalledTimes(1);
});
