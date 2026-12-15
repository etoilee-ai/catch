import { expect, it, vi } from "vitest";
import { RecentImages } from "../src/features/projects/conversation/recentImages";

it("keeps recent images within the size budget, dropping the least recently shown first", () => {
  const images = new RecentImages(50);
  const image = (fill: string) => fill.repeat(20);
  images.set("a", image("a"));
  images.set("b", image("b"));
  expect(images.get("a")).toBeDefined();
  images.set("c", image("c"));
  expect(images.get("b")).toBeUndefined();
  expect(images.get("a")).toBeDefined();
  expect(images.get("c")).toBeDefined();
  images.set("huge", image("h").repeat(3));
  expect(images.get("huge")).toBeUndefined();
  expect(images.get("a")).toBeDefined();
});

it("hands remembered images over one at a time, each after a paint", async () => {
  const paints: (() => void)[] = [];
  const images = new RecentImages(50, () => new Promise((resolve) => paints.push(resolve)));
  images.set("a", "a");
  images.set("b", "b");
  const shown: string[] = [];
  const reads = ["a", "b"].map((key) =>
    images.read(key, async () => ({ src: "loaded" })).then((image) => shown.push(image.src)),
  );
  await Promise.resolve();
  expect(shown).toEqual([]);
  expect(paints).toHaveLength(1);
  paints[0]!();
  await vi.waitFor(() => expect(shown).toEqual(["a"]));
  expect(paints).toHaveLength(2);
  paints[1]!();
  await Promise.all(reads);
  expect(shown).toEqual(["a", "b"]);
});

it("skips abandoned queued deliveries without using their paint slots", async () => {
  const paints: (() => void)[] = [];
  const afterPaint = vi.fn<() => Promise<void>>(() => new Promise<void>((resolve) => paints.push(resolve)));
  const images = new RecentImages(50, afterPaint);
  images.set("a", "a");
  const controller = new AbortController();
  const load = async () => ({ src: "loaded" });
  const first = images.read("a", load);
  const abandoned = images.read("a", load, () => controller.signal);
  const next = images.read("a", load);
  await Promise.resolve();
  controller.abort();
  paints[0]!();
  await first;
  await vi.waitFor(() => expect(afterPaint).toHaveBeenCalledTimes(2));
  paints[1]!();
  await expect(next).resolves.toEqual({ src: "a" });
  await abandoned;
  expect(afterPaint).toHaveBeenCalledTimes(2);
});

it("cancels an abandoned active paint even when animation frames are suspended", async () => {
  const callbacks = new Map<number, FrameRequestCallback>();
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callbacks.set(++id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (frame: number) => callbacks.delete(frame));
  try {
    const images = new RecentImages();
    images.set("a", "a");
    const controller = new AbortController();
    const abandoned = images.read(
      "a",
      async () => ({ src: "loaded" }),
      () => controller.signal,
    );
    await Promise.resolve();
    expect(callbacks.size).toBe(1);
    controller.abort();
    await abandoned;
    expect(callbacks.size).toBe(0);
    const next = images.read("a", async () => ({ src: "loaded" }));
    await Promise.resolve();
    expect(callbacks.size).toBe(1);
    for (let i = 0; i < 2; i++) {
      const [frame, callback] = [...callbacks][0]!;
      callbacks.delete(frame);
      callback(0);
    }
    await expect(next).resolves.toEqual({ src: "a" });
    expect(callbacks.size).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});
