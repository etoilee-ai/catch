import { expect, type Page } from "@playwright/test";

type Reads = { pending: number; started: number };

const engineReads = new WeakMap<Page, Reads>();

/** Counts the engine reads `page` starts and has in flight, which `settled` waits out. */
export function countEngineReads(page: Page) {
  const read = (url: string) => new URL(url).pathname.startsWith("/__engine/api/");
  const reads: Reads = { pending: 0, started: 0 };
  engineReads.set(page, reads);
  page.on("request", (request) => {
    if (!read(request.url())) return;
    reads.pending += 1;
    reads.started += 1;
  });
  const done = (request: { url(): string }) => read(request.url()) && (reads.pending -= 1);
  page.on("requestfinished", done);
  page.on("requestfailed", done);
}

/** How long no control may move before the page counts as settled. */
const STILL_MS = 200;

/**
 * Waits until the page has read what it shows and its controls stop moving. A page whose sections
 * read apart moves a control as each section above it answers, and WebKit clicks where the control
 * was when the click began, so the click lands on nothing. A read held with `control` never
 * settles: hold only writes, or calls made after this wait.
 */
export async function settled(page: Page) {
  const reads = engineReads.get(page);
  if (!reads) throw new Error("settled needs the page fixture, which counts the engine's reads");
  // A section can start its read only once the one above it has answered, so a still page counts
  // only when no read was in flight, none showed a skeleton and none started while it was watched.
  await expect
    .poll(async () => {
      const started = reads.started;
      if (reads.pending > 0 || (await page.locator(".skeleton").count()) > 0) return false;
      const still = await page.evaluate(stillFor, STILL_MS);
      return still && reads.started === started;
    })
    .toBe(true);
}

/** In the page: whether no control moves within `ms`. */
function stillFor(ms: number) {
  type Box = { left: number; top: number; width: number; height: number };
  const page = globalThis as unknown as {
    document: { querySelectorAll(selector: string): Iterable<{ getBoundingClientRect(): Box }> };
  };
  const boxes = () =>
    Array.from(page.document.querySelectorAll("button, a, input, select, textarea, [role]"), (element) => {
      const box = element.getBoundingClientRect();
      return `${box.left},${box.top},${box.width},${box.height}`;
    }).join(";");
  const before = boxes();
  return new Promise<boolean>((resolve) => setTimeout(() => resolve(boxes() === before), ms));
}
