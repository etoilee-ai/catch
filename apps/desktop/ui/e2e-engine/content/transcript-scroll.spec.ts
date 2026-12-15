// Where the transcript keeps the reader while rows change size: a reply the scripted agent streams
// into a live turn (stepped through catch-dev-server) and a turn that ends and folds its work, on
// the long working conversation of fixtures/engine-preview/content.
import type { Locator, Page } from "@playwright/test";
import { continueHere, openConversation, send, titles, workingRows } from "./conversation";
import { expect, stepAgent, test } from "./test";

type Bounds = { top: number; bottom: number; height: number };
type Row = {
  dataset: Record<string, string>;
  style: { paddingBottom: string };
  getBoundingClientRect(): Bounds;
};
type ScrollPane = {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
  getBoundingClientRect(): Bounds;
  querySelector(selector: string): Row | null;
  querySelectorAll(selector: string): Iterable<Row>;
};

const lastIndex = workingRows.full * workingRows.repeats - 1;
const chunk = (text: string) => ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });

async function openLongTranscript(page: Page) {
  await openConversation(page, titles.working);
  await page.getByRole("radio", { name: "完整", exact: true }).click();
  const transcript = page.locator(".transcript");
  await expect(transcript.locator(`[data-index='${lastIndex}']`)).toBeInViewport();
  await expect.poll(() => distanceFromEnd(transcript)).toBeLessThanOrEqual(1);
  return transcript;
}

function distanceFromEnd(transcript: Locator) {
  return transcript.evaluate((element) => {
    const pane = element as unknown as ScrollPane;
    return pane.scrollHeight - pane.clientHeight - pane.scrollTop;
  });
}

const scrollTop = (transcript: Locator) =>
  transcript.evaluate((element) => (element as unknown as ScrollPane).scrollTop);
const height = (row: Locator) =>
  row.evaluate((element) => (element as unknown as Row).getBoundingClientRect().height);

test("a growing reply only follows when the reader returns to the end", async ({ page }) => {
  const transcript = await openLongTranscript(page);
  await continueHere(page);
  await send(page, "step");
  await stepAgent({ updates: [chunk("先看一下现在的读取方式。")] });
  const reply = transcript.locator(".transcript-row").filter({ hasText: "先看一下现在的读取方式。" });
  await expect(reply).toBeInViewport();
  await expect.poll(() => distanceFromEnd(transcript)).toBeLessThanOrEqual(1);
  await transcript.hover({ position: { x: 50, y: 100 } });

  await page.mouse.wheel(0, -24);
  await expect.poll(() => distanceFromEnd(transcript)).toBeGreaterThan(1);
  const jump = page.getByRole("button", { name: "回到最新" });
  const hint = page.getByRole("tooltip", { name: "回到最新" });
  await jump.hover();
  await expect(hint).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(hint).toBeHidden();
  const distance = await distanceFromEnd(transcript);
  const top = await scrollTop(transcript);
  const before = await height(reply);
  await stepAgent({ updates: [chunk("\n\n现在一次读完整个文件，改成逐行读取。\n\n旧格式那段先不动。")] });
  await expect(reply).toContainText("旧格式那段先不动。");
  const grown = (await height(reply)) - before;
  expect(grown).toBeGreaterThan(24);
  await expect.poll(() => distanceFromEnd(transcript)).toBeCloseTo(distance + grown, 0);
  expect(await scrollTop(transcript)).toBeCloseTo(top, 0);
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ ...viewport, height: viewport.height - 48 });
  await expect.poll(() => distanceFromEnd(transcript)).toBeCloseTo(distance + grown + 48, 0);

  await page.getByRole("button", { name: "在对话中查找" }).focus();
  await page.keyboard.press("Tab");
  await expect(jump).toBeFocused();
  await expect(hint).toBeVisible();
  await page.keyboard.press("Enter");
  await expect.poll(() => distanceFromEnd(transcript)).toBeLessThanOrEqual(1);
  await expect(jump).toBeHidden();
  await expect(transcript).toBeFocused();
  await stepAgent({ updates: [chunk("\n\n" + "改完跑一下测试。\n\n".repeat(6))] });
  await expect.poll(() => height(reply)).toBeGreaterThan(before + grown + 96);
  await expect.poll(() => distanceFromEnd(transcript)).toBeLessThanOrEqual(1);
  await page.setViewportSize({ ...viewport, height: viewport.height - 96 });
  await expect.poll(() => distanceFromEnd(transcript)).toBeLessThanOrEqual(1);
  await stepAgent({ end: "end_turn" });
});

// Shrinks the transcript and moves it up in one task, as WebKit does when a permission request
// shrinks the view as the reply's rows arrive; with `wheel`, the reader's wheel comes in that frame.
function shrinkAndScrollUp(transcript: Locator, wheel: boolean) {
  return transcript.evaluate((element, withWheel) => {
    type Wheel = new (type: string, init: { deltaY: number; bubbles: boolean }) => object;
    type Pane = ScrollPane & {
      style: { flex: string; height: string };
      dispatchEvent(event: object): boolean;
    };
    const pane = element as unknown as Pane;
    const visible = pane.clientHeight;
    const { WheelEvent } = globalThis as unknown as { WheelEvent: Wheel };
    if (withWheel) pane.dispatchEvent(new WheelEvent("wheel", { deltaY: -14, bubbles: true }));
    pane.style.flex = "none";
    pane.style.height = `${visible - 45}px`;
    pane.scrollTop -= 14;
  }, wheel);
}

test("a scroll the browser makes as the view shrinks and rows grow keeps following", async ({ page }) => {
  const transcript = await openLongTranscript(page);
  const jump = page.getByRole("button", { name: "回到最新" });
  await expect(jump).toBeHidden();
  // No reader input comes with WebKit's own scroll, so following must not end.
  await shrinkAndScrollUp(transcript, false);
  await expect.poll(() => distanceFromEnd(transcript)).toBeLessThanOrEqual(1);
  await expect(jump).toBeHidden();
});

test("the reader's scroll up in a frame where the view shrinks ends following", async ({ page }) => {
  const transcript = await openLongTranscript(page);
  await shrinkAndScrollUp(transcript, true);
  await expect(page.getByRole("button", { name: "回到最新" })).toBeVisible();
  expect(await distanceFromEnd(transcript)).toBeGreaterThan(1);
});

for (const press of ["pointerdown", "touchstart"] as const) {
  test(`a plain ${press} does not turn layout movement into reader scrolling`, async ({ page }) => {
    const transcript = await openLongTranscript(page);
    const text = transcript.locator(".message").last();
    await text.dispatchEvent(press, { buttons: 1 });
    await shrinkAndScrollUp(transcript, false);
    await expect.poll(() => distanceFromEnd(transcript)).toBeLessThanOrEqual(1);
    await expect(page.getByRole("button", { name: "回到最新" })).toBeHidden();
  });
}

test("an overlay scrollbar press is reader input inside the client width", async ({ page }) => {
  const transcript = await openLongTranscript(page);
  const box = await transcript.boundingBox();
  if (!box) throw new Error("Transcript has no bounds");
  await transcript.dispatchEvent("pointerdown", {
    buttons: 1,
    clientX: box.x + box.width - 5,
    clientY: box.y + box.height / 2,
  });
  await shrinkAndScrollUp(transcript, false);
  await expect(page.getByRole("button", { name: "回到最新" })).toBeVisible();
  expect(await distanceFromEnd(transcript)).toBeGreaterThan(1);
});

for (const gesture of ["touch", "pointer"] as const) {
  test(`a held ${gesture} can start scrolling after the input window`, async ({ page }) => {
    await page.clock.install();
    const transcript = await openLongTranscript(page);
    await transcript.dispatchEvent(gesture === "touch" ? "touchstart" : "pointerdown", { buttons: 1 });
    await page.clock.fastForward(400);
    await transcript.dispatchEvent(gesture === "touch" ? "touchmove" : "pointermove", { buttons: 1 });
    await shrinkAndScrollUp(transcript, false);
    await expect(page.getByRole("button", { name: "回到最新" })).toBeVisible();
    expect(await distanceFromEnd(transcript)).toBeGreaterThan(1);
  });
}

test("measured height and scroll compensation preserve the reading position in the same frame", async ({
  page,
}) => {
  // Capture the visible position after the virtualizer's observer, before a later React commit can
  // hide a mismatch between scrollTop and the translated row positions.
  await page.addInitScript(() => {
    type Observer = { observe(target: Row): void; disconnect(): void };
    type ResizeCallback = (entries: { target: Row }[], observer: Observer) => void;
    const browser = globalThis as unknown as {
      ResizeObserver: new (callback: ResizeCallback) => Observer;
      document: { querySelector(selector: string): ScrollPane | null };
      anchorOffsets?: number[];
    };
    browser.ResizeObserver = class extends browser.ResizeObserver {
      constructor(callback: ResizeCallback) {
        super((entries, observer) => {
          callback(entries, observer);
          const pane = browser.document.querySelector(".transcript");
          const anchor = pane?.querySelector("[data-scroll-test-anchor]");
          if (pane && anchor && entries.some(({ target }) => "scrollTestResize" in target.dataset)) {
            (browser.anchorOffsets ??= []).push(
              anchor.getBoundingClientRect().top - pane.getBoundingClientRect().top,
            );
          }
        });
      }
    };
  });
  const transcript = await openLongTranscript(page);
  await transcript.hover({ position: { x: 50, y: 100 } });
  await page.mouse.wheel(0, -2300);
  await expect.poll(() => distanceFromEnd(transcript)).toBeGreaterThan(1000);
  const measurement = { before: null as number | null };
  await expect
    .poll(async () => {
      measurement.before ??= await transcript.evaluate((element) => {
        const pane = element as unknown as ScrollPane;
        const top = pane.getBoundingClientRect().top;
        const rows = [...pane.querySelectorAll(".transcript-row")];
        const anchor = rows.find((row) => row.getBoundingClientRect().top > top + 8);
        const above = rows.find((row) => row.getBoundingClientRect().bottom < top - 16);
        if (!anchor || !above) return null;
        anchor.dataset.scrollTestAnchor = "";
        above.dataset.scrollTestResize = "";
        const offset = anchor.getBoundingClientRect().top - top;
        // A row above the reader is measured again, as one is when its content settles.
        above.style.paddingBottom = "96px";
        return offset;
      });
      return measurement.before;
    })
    .not.toBeNull();
  const offsets = async () =>
    page.evaluate(() => (globalThis as unknown as { anchorOffsets?: number[] }).anchorOffsets ?? []);
  await expect.poll(async () => (await offsets()).length).toBeGreaterThan(0);
  if (measurement.before === null) throw new Error("No mounted rows above the viewport");
  for (const offset of await offsets()) expect(offset).toBeCloseTo(measurement.before, 0);
});

test("keeps following when compact mode replaces intermediate rows with turn changes", async ({ page }) => {
  await openConversation(page, titles.working);
  await expect(page.getByRole("radio", { name: "精简", exact: true })).toBeChecked();
  const transcript = page.locator(".transcript");
  await continueHere(page);
  await send(page, "step");
  const diff = {
    type: "diff",
    path: "codex.mjs",
    oldText: "const records = readFileSync(path);\n",
    newText: "const stream = createReadStream(path);\n",
  };
  const output = (text: string) => [{ type: "content", content: { type: "text", text } }];
  const reply = Array.from({ length: 28 }, () => "41 个测试通过，2 个和旧格式有关的用例待确认。").join(
    "\n\n",
  );
  await stepAgent({
    updates: [
      chunk("正在把 readFileSync 换成 readline。"),
      {
        sessionUpdate: "tool_call",
        toolCallId: "edit",
        title: "Edit codex.mjs",
        kind: "edit",
        status: "completed",
        locations: [{ path: "codex.mjs" }],
        content: [diff],
      },
      {
        sessionUpdate: "tool_call",
        toolCallId: "test",
        title: "npm test",
        kind: "execute",
        status: "in_progress",
        content: output("# tests 43"),
      },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "test",
        status: "completed",
        content: output("# tests 43\n# pass 41"),
      },
      chunk(reply),
    ],
  });
  await expect(transcript.getByText(/41 个测试通过/).first()).toBeAttached();
  await expect.poll(() => distanceFromEnd(transcript)).toBeLessThanOrEqual(1);

  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(transcript.getByText("查看本轮变更", { exact: true })).toBeInViewport();
  await expect.poll(() => distanceFromEnd(transcript)).toBeLessThanOrEqual(1);
});
