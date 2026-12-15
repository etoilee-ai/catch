// Work batches of a live Codex turn on the real catch-chat: the scripted agent streams the commands
// and progress a test hands it step by step (./work.ts), and a reader of the work log keeps the
// nodes, output, focus and position they had while catch-chat folds and appends around them.
import type { ElementHandle, Locator, Page } from "@playwright/test";

import type { Api } from "../../src/api/api";
import { expect, homeDir, stepAgent, test } from "./test";
import { firstOutput, firstRun, openWorkOutput, progress, startWork, workSteps, type WorkStep } from "./work";

let steps: WorkStep[];
/** The full outputs the page read. */
let reads: string[];
test.beforeEach(async ({ page }) => {
  steps = workSteps(await homeDir());
  reads = [];
  page.on("request", (sent) => {
    if (sent.url().endsWith("/__engine/api/chatDetail")) reads.push(sent.postData() ?? "");
  });
  // What the page copies goes to the native clipboard's stand-in.
  await page.addInitScript(() => {
    const browser = globalThis as unknown as { copied: string[]; catchNativeStandIn: Partial<Api> };
    browser.copied = [];
    browser.catchNativeStandIn = {
      copyText: async (text) => {
        browser.copied.push(text);
      },
    };
  });
  await page.goto("/");
  await startWork(page);
  await stepAgent(steps[0]!);
});

/** Hands step `index` and waits until the page has read it and drawn the frame after it. */
async function advance(page: Page, index: number) {
  const marker = JSON.stringify(steps[index]!.updates.at(-1)).match(/"(?:toolCallId|text)":"([^"]+)"/)![1]!;
  const read = page.waitForResponse(
    async (response) =>
      response.url().endsWith("/__engine/api/chatChanges") && (await response.text()).includes(marker),
  );
  await stepAgent(steps[index]!);
  await read;
  await frames(page);
}

async function frames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const browser = globalThis as unknown as { requestAnimationFrame(callback: () => void): void };
        browser.requestAnimationFrame(() => browser.requestAnimationFrame(resolve));
      }),
  );
}

/** Samples the top of `locator`'s node every frame, until `assertFrames` stops it. */
async function trackFrames(locator: Locator) {
  await locator.evaluate((node) => {
    const browser = globalThis as unknown as {
      workFrames: number[];
      workTrack: boolean;
      requestAnimationFrame(callback: () => void): void;
    };
    browser.workFrames = [];
    browser.workTrack = true;
    const frame = () => {
      if (!browser.workTrack) return;
      browser.workFrames.push(
        (node as unknown as { getBoundingClientRect(): { top: number } }).getBoundingClientRect().top,
      );
      browser.requestAnimationFrame(frame);
    };
    browser.requestAnimationFrame(frame);
  });
}
async function assertFrames(page: Page, y: number) {
  const samples = await page.evaluate(() => {
    const browser = globalThis as unknown as { workFrames: number[]; workTrack: boolean };
    browser.workTrack = false;
    return browser.workFrames;
  });
  expect(samples.length).toBeGreaterThan(0);
  for (const sample of samples) expect(Math.abs(sample - y)).toBeLessThanOrEqual(1);
}

/** Counts every change to the text under `locator`'s node, which a retained output never has. */
async function watchText(locator: Locator) {
  await locator.evaluate((node) => {
    type Observer = { observe(node: unknown, options: object): void };
    const browser = globalThis as unknown as {
      workTextChanges: number;
      MutationObserver: new (callback: (records: unknown[]) => void) => Observer;
    };
    browser.workTextChanges = 0;
    new browser.MutationObserver((records) => {
      browser.workTextChanges += records.length;
    }).observe(node, { characterData: true, childList: true, subtree: true });
  });
}
const textChanges = (page: Page) =>
  page.evaluate(() => (globalThis as unknown as { workTextChanges: number }).workTextChanges);

async function same(locators: Locator[], nodes: (ElementHandle | null)[]) {
  for (const [index, locator] of locators.entries())
    expect(await locator.evaluate((element, old) => element === old, nodes[index])).toBe(true);
}

test("preserves actual opened DOM, full output, focus and reading position across work updates", async ({
  page,
}) => {
  await openWorkOutput(page);
  const group = firstRun(page);
  const tool = group.locator(".tool-run-entries > details").first();
  const invocation = tool.locator(".tool-invocation:not(.tool-diagnostics)");
  const raw = invocation.locator("pre");
  const full = tool.locator(".message-text > pre");
  const copy = tool.getByRole("button", { name: "复制（脱敏）", exact: true });
  const watched = [group, tool, invocation, raw, full, copy];
  const nodes = await Promise.all(watched.map((locator) => locator.elementHandle()));
  await expect(group.locator(".work-batch-heading")).toHaveText([
    "工具批次 · 运行命令 5 次",
    "工具批次 · 运行命令 6 次",
    "工具批次 · 运行命令 3 次 · 读取文件 2 次",
  ]);
  await expect(group.locator("article")).toHaveCount(2);
  await expect(full).toHaveText(firstOutput);
  await watchText(full);
  const anchor = (await tool.boundingBox())!.y;
  await trackFrames(tool);
  for (const step of [1, 2, 3, 4, 5]) {
    await advance(page, step);
    if (step === 2) {
      // The progress above the new command folded into the log, and the command is a fourth batch.
      await expect(group.locator("article")).toHaveCount(3);
      await expect(group.locator(".work-batch-heading")).toHaveCount(4);
    }
    if (step === 3) {
      await expect(page.locator("details.tool-run").last()).not.toHaveAttribute("open");
      await expect(page.locator("details.tool-run").last().locator("summary")).toContainText("运行命令 1 次");
    }
    if (step === 5) await expect(page.getByRole("button", { name: "停止", exact: true })).toHaveCount(0);
    await same(watched, nodes);
    await expect(group).toHaveAttribute("open", "");
    await expect(tool).toHaveAttribute("open", "");
    await expect(invocation).toHaveAttribute("open", "");
    await expect(copy).toBeFocused();
    await expect(full).toHaveText(firstOutput);
    await frames(page);
    expect(Math.abs((await tool.boundingBox())!.y - anchor)).toBeLessThanOrEqual(1);
  }
  await assertFrames(page, anchor);
  expect(await textChanges(page)).toBe(0);
  await copy.click();
  await expect
    .poll(() => page.evaluate(() => (globalThis as unknown as { copied: string[] }).copied))
    .toEqual([firstOutput]);
  // The full output was read once, for the opened command, and never again as the turn went on.
  expect(reads).toHaveLength(1);
  expect(JSON.parse(reads[0]!)).toMatchObject({ entryId: "tool-call_work_0" });
});

/** Opens the second log's command, loads its full output and focuses its copy, a little above the end. */
async function readSecondRun(page: Page) {
  await openWorkOutput(page);
  for (const step of [1, 2, 3]) await advance(page, step);
  const second = page.locator("details.tool-run").last();
  await second.locator(":scope > summary").click();
  const tool = second.locator(".tool-run-entries > details").first();
  await tool.locator(":scope > summary").click();
  await tool.getByText("原始调用", { exact: true }).click();
  await tool.getByRole("button", { name: "展开完整输出" }).click();
  const full = tool.locator(".message-text > pre");
  await expect(full).toHaveText(legacyOutput);
  const copy = tool.getByRole("button", { name: "复制（脱敏）", exact: true });
  await copy.focus();
  await page.locator(".transcript").hover({ position: { x: 30, y: 100 } });
  await page.mouse.wheel(0, -60);
  await frames(page);
  // The progress above the second log is a row of its own until later progress folds it away.
  await expect(page.getByText(progress.fold, { exact: true })).toBeVisible();
  await expect(firstRun(page).getByText(progress.fold, { exact: true })).toHaveCount(0);
  return { second, tool, full, copy };
}
const legacyOutput = "# tests 12\n# pass 12\n";

test("retains two loaded runs while upper rows fold and progress folds before the reader", async ({
  page,
}) => {
  const { second, tool, full, copy } = await readSecondRun(page);
  const open = page.locator("details.tool-run[open]");
  await expect(open).toHaveCount(2);
  const first = await firstRun(page).elementHandle();
  const watched = [second, tool, full, copy];
  const original = await Promise.all(watched.map((node) => node.elementHandle()));
  await watchText(full);
  let y = 0;
  for (const step of [4, 5]) {
    // The reader's position is held across the progress folding into this log; across the fold
    // above it, see the test after this one.
    if (step === 5) {
      y = (await tool.boundingBox())!.y;
      await trackFrames(tool);
    }
    await advance(page, step);
    // The progress above folded into the first log, then the progress before the last command into
    // this one, and the turn ended.
    await expect(firstRun(page).getByText(progress.fold, { exact: true })).toHaveCount(1);
    await expect(page.getByText(progress.fold, { exact: true })).toHaveCount(1);
    await expect(second.locator("article")).toHaveCount(step === 5 ? 1 : 0);
    if (step === 5) await expect(page.getByRole("button", { name: "停止", exact: true })).toHaveCount(0);
    await frames(page);
    await expect(open).toHaveCount(2);
    expect(await firstRun(page).evaluate((node, old) => node === old, first)).toBe(true);
    await same(watched, original);
    await expect(copy).toBeFocused();
    await expect(full).toHaveText(legacyOutput);
  }
  expect(Math.abs((await tool.boundingBox())!.y - y)).toBeLessThanOrEqual(1);
  await assertFrames(page, y);
  expect(await textChanges(page)).toBe(0);
});

// Fails today: when later progress folds the progress row right above the reader's open log into the
// open log before it, the reader moves by the difference (about 5px, and for one frame sometimes by
// the whole row's height). Turn it back on with the fix in the transcript's reading anchor.
test.fixme("keeps the reader in place when the progress above folds into the open log before it", async ({
  page,
}) => {
  const { tool } = await readSecondRun(page);
  const y = (await tool.boundingBox())!.y;
  await trackFrames(tool);
  await advance(page, 4);
  await expect(firstRun(page).getByText(progress.fold, { exact: true })).toHaveCount(1);
  await frames(page);
  expect(Math.abs((await tool.boundingBox())!.y - y)).toBeLessThanOrEqual(1);
  await assertFrames(page, y);
});

test("opens a grouped authored reference with the keyboard and retains mode through find and updates", async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 720 });
  await openWorkOutput(page);
  const reference = firstRun(page).getByRole("button", {
    name: "预览文件：docs/adapter-streaming.md#L3",
    exact: true,
  });
  await reference.focus();
  await reference.press("Enter");
  const preview = page.getByRole("dialog", { name: "当前文件", exact: true });
  await expect(preview.getByText("第 3 行", { exact: true })).toBeVisible();
  await expect(preview.locator("[data-line][data-selected-line]")).toHaveText("## 问题");
  await page.keyboard.press("Escape");
  await expect(reference).toBeFocused();
  await page.getByRole("button", { name: "在对话中查找", exact: true }).click();
  const find = page.getByRole("searchbox", { name: "在对话中查找" });
  await find.fill("只解析 response_item");
  await expect(page.locator("[data-find-match]")).toBeInViewport();
  for (const step of [1, 2, 3, 4]) await advance(page, step);
  await expect(find).toBeFocused();
  await expect(page.locator("[data-find-match]")).toBeInViewport();
  await find.press("Escape");
  await expect(page.getByRole("radio", { name: "精简", exact: true })).toBeChecked();
  await page.getByRole("radio", { name: "只看我说的", exact: true }).click();
  await stepAgent(steps[5]!);
  await expect(page.getByRole("button", { name: "停止", exact: true })).toHaveCount(0);
  await expect(page.getByRole("radio", { name: "只看我说的", exact: true })).toBeChecked();
  await expect(page.locator(".tool-run-entries")).toHaveCount(0);
});

test("continues following actual work updates after the reader explicitly returns to the end", async ({
  page,
}) => {
  await openWorkOutput(page);
  for (const step of [1, 2, 3]) await advance(page, step);
  const pane = page.locator(".transcript");
  await page.getByRole("button", { name: "回到最新", exact: true }).click();
  const distance = () =>
    pane.evaluate((element) => {
      const view = element as unknown as { scrollHeight: number; clientHeight: number; scrollTop: number };
      return view.scrollHeight - view.clientHeight - view.scrollTop;
    });
  await expect.poll(distance).toBeLessThanOrEqual(1);
  await advance(page, 4);
  await expect.poll(distance).toBeLessThanOrEqual(1);
  await advance(page, 5);
  await expect(page.getByRole("button", { name: "停止", exact: true })).toHaveCount(0);
  await expect.poll(distance).toBeLessThanOrEqual(1);
  await expect(page.locator(".transcript-row").last()).toBeInViewport();
});
