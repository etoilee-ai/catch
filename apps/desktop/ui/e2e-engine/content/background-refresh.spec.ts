// A change an agent writes while the user reads an older conversation: the writer syncs it and
// announces DataChanged, and the lists and the open conversation are read again (held by the
// server's controls) without moving the selection or either reading position.
import type { Locator, Page } from "@playwright/test";
import { control, expect, homeDir, test } from "./test";
import { files, openConversation, titles, workingRows } from "./conversation";
import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";

type Row = {
  dataset: { index?: string };
  getBoundingClientRect(): { top: number; bottom: number };
};
type Scroller = {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  getBoundingClientRect(): { top: number };
  querySelectorAll(selector: string): Iterable<Row>;
};

/** The reads a data change makes stale that the reader sees: the lists and the open conversation. */
const refreshed = ["chatHistory", "listProjects", "listSessions"];

async function readingPosition(transcript: Locator) {
  return transcript.evaluate((element) => {
    const pane = element as unknown as Scroller;
    const top = pane.getBoundingClientRect().top;
    const anchor = [...pane.querySelectorAll(".transcript-row")].find(
      (row) => row.getBoundingClientRect().top >= top,
    );
    if (!anchor) throw new Error("The reader has a visible message anchor");
    return {
      index: anchor.dataset.index,
      offset: anchor.getBoundingClientRect().top - top,
      scroll: pane.scrollTop,
    };
  });
}

async function settleFrame(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const browser = globalThis as unknown as { requestAnimationFrame(callback: () => void): void };
        browser.requestAnimationFrame(() => browser.requestAnimationFrame(() => resolve()));
      }),
  );
}

/** The agent answers in another conversation: a new prompt record after its last one, as Claude Code appends it. */
async function promptElsewhere() {
  const home = await homeDir();
  const file = join(home, files.references);
  const records = (await readFile(file, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const prompt = records.findLast((record) => record.turnPosition);
  const last = records.findLast((record) => record.uuid);
  const [uuid, promptId] = ["4f1c8a0e-6b0d-4c55-9d2e-1b7a3c9e5f21", "8e2b7d4a-3f6c-4a1e-b5d9-7c0e2a4f6b13"];
  const next = prompt.turnPosition.promptIndex + 1;
  const record = {
    ...prompt,
    uuid,
    parentUuid: last.uuid,
    promptId,
    turnPromptId: promptId,
    turnAttributionKey: uuid,
    turnPosition: { promptIndex: next, turnIndex: next },
    timestamp: new Date(Date.parse(last.timestamp) + 60_000).toISOString(),
    message: { ...prompt.message, content: [{ text: "把版本号也写进方案。", type: "text" }] },
  };
  await appendFile(file, JSON.stringify(record) + "\n");
}

test("DataChanged keeps the selected historical conversation and both reading positions while queries refresh", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 560 });
  await openConversation(page, titles.working);
  await page.getByRole("radio", { name: "完整", exact: true }).click();
  const transcript = page.locator(".transcript");
  const last = workingRows.full * workingRows.repeats - 1;
  await expect(transcript.locator(`[data-index='${last}']`)).toBeInViewport();
  await transcript.hover({ position: { x: 50, y: 100 } });
  await page.mouse.wheel(0, -2200);
  await expect(page.getByRole("button", { name: "回到最新" })).toBeVisible();

  const list = page.locator(".tree-rows");
  await list.hover({ position: { x: 80, y: 100 } });
  await page.mouse.wheel(0, 140);
  await expect
    .poll(() => list.evaluate((element) => (element as unknown as Scroller).scrollTop))
    .toBeGreaterThan(0);
  await settleFrame(page);
  const before = await readingPosition(transcript);
  const listBefore = await list.evaluate((element) => (element as unknown as Scroller).scrollTop);
  const selected = page.locator(".tree-row[aria-current='true']");
  const selectedText = await selected.locator(".tree-conversation-name").textContent();
  expect(before.scroll).toBeGreaterThan(0);
  expect(selectedText).toContain(titles.working);
  // Mark the mounted viewport as well as its measured position: remounting with restored numbers
  // would still interrupt selection and reading while the held reads are pending.
  await transcript.evaluate(
    (element) =>
      ((element as unknown as { dataset: Record<string, string> }).dataset.refreshMounted = "true"),
  );

  async function expectUnchanged() {
    await expect(page.locator(".transcript[data-refresh-mounted='true']")).toBeVisible();
    await expect(selected.locator(".tree-conversation-name")).toHaveText(selectedText!);
    const current = await readingPosition(transcript);
    expect(current.index).toBe(before.index);
    expect(current.offset).toBeCloseTo(before.offset, 0);
    expect(current.scroll).toBeCloseTo(before.scroll, 0);
    expect(await list.evaluate((element) => (element as unknown as Scroller).scrollTop)).toBeCloseTo(
      listBefore,
      0,
    );
  }

  for (const method of refreshed) await control({ method, hold: true });
  const asked = new Set<string>();
  const answered = new Set<string>();
  page.on("request", (request) => asked.add(new URL(request.url()).pathname.split("/").at(-1)!));
  page.on("requestfinished", (request) => answered.add(new URL(request.url()).pathname.split("/").at(-1)!));
  await promptElsewhere();
  await expect.poll(() => refreshed.filter((method) => asked.has(method))).toEqual(refreshed);
  await settleFrame(page);
  try {
    expect(refreshed.filter((method) => answered.has(method))).toEqual([]);
    await expectUnchanged();
  } finally {
    for (const method of refreshed) await control({ method });
  }
  await expect.poll(() => refreshed.filter((method) => answered.has(method))).toEqual(refreshed);
  await settleFrame(page);
  await expectUnchanged();
});
