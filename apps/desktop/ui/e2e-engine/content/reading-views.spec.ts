// Reading the long working conversation of fixtures/engine-preview/content: an expanded tool stays
// where the reader clicked it and stays open after its row leaves the mounted window, and switching
// views keeps the message or the prompt the reader was at.
import type { Locator } from "@playwright/test";
import { openConversation, titles, workingRows } from "./conversation";
import { expect, test } from "./test";

async function scrollTranscript(transcript: Locator, top: number | "end") {
  await transcript.dispatchEvent("wheel", { deltaY: -1 });
  await transcript.evaluate((element, target) => {
    const view = element as unknown as { scrollHeight: number; scrollTop: number };
    view.scrollTop = target === "end" ? view.scrollHeight : target;
  }, top);
}

const lastCompact = workingRows.compact * workingRows.repeats - 1;

test("anchors tool expansion and keeps it open across virtual scrolling", async ({ page }) => {
  await openConversation(page, titles.working);
  const transcript = page.locator(".transcript");
  await expect(transcript.locator(`[data-index='${lastCompact}']`)).toBeInViewport();
  await scrollTranscript(transcript, 0);
  const run = transcript.locator(".transcript-row[data-index='4']");
  const summary = run.getByText("修改文件 1 次 · 写入 1 个文件", { exact: true });
  await expect(summary).toBeInViewport();
  const initial = (await summary.boundingBox())!.y;
  await summary.click();
  await expect(run.locator("details.message-tool > summary").first()).toBeInViewport();
  expect((await summary.boundingBox())!.y).toBeCloseTo(initial);
  await scrollTranscript(transcript, "end");
  await expect(run).toHaveCount(0);
  await scrollTranscript(transcript, 0);
  await expect(run.locator("details.message-tool > summary").first()).toBeInViewport();
});

test("keeps the current message or user turn when switching reading views", async ({ page }) => {
  await openConversation(page, titles.working);
  const transcript = page.locator(".transcript");
  const row = (index: number) => transcript.locator(`.transcript-row[data-index='${index}']`);
  const choose = (name: string) => page.getByRole("radio", { name, exact: true }).click();
  const offset = async (index: number) =>
    (await row(index).boundingBox())!.y - (await transcript.boundingBox())!.y;
  const moveTo = (index: number) =>
    row(index).evaluate((element) => {
      interface Position {
        top: number;
      }
      const line = element as unknown as {
        getBoundingClientRect(): Position;
        closest(selector: string): { scrollTop: number; getBoundingClientRect(): Position };
      };
      const view = line.closest(".transcript");
      view.scrollTop += line.getBoundingClientRect().top - view.getBoundingClientRect().top + 3;
    });
  const distanceFromEnd = () =>
    transcript.evaluate((element) => {
      const view = element as unknown as { scrollHeight: number; scrollTop: number; clientHeight: number };
      return view.scrollHeight - view.scrollTop - view.clientHeight;
    });

  await expect(row(lastCompact)).toBeInViewport();
  await scrollTranscript(transcript, 0);
  await expect(row(4)).toBeInViewport();
  await scrollTranscript(transcript, 2_500);
  const olderPrompt = transcript.locator(".transcript-row").filter({
    hasText: "方案可以，旧格式那段先不动",
  });
  const visiblePrompt = () =>
    olderPrompt.evaluateAll((rows) => {
      interface Bounds {
        top: number;
        bottom: number;
      }
      for (const element of rows) {
        const candidate = element as unknown as {
          getAttribute(name: string): string;
          getBoundingClientRect(): Bounds;
          closest(selector: string): { getBoundingClientRect(): Bounds } | null;
        };
        const viewport = candidate.closest(".transcript")?.getBoundingClientRect();
        const { top, bottom } = candidate.getBoundingClientRect();
        if (viewport && top >= viewport.top && bottom <= viewport.bottom)
          return Number(candidate.getAttribute("data-index"));
      }
      return 0;
    });
  await expect.poll(visiblePrompt).toBeGreaterThan(24);
  const compactIndex = await visiblePrompt();
  // The prompt is the fourth row of its repeated turn pair in compact and full alike.
  const repeat = Math.floor(compactIndex / workingRows.compact);
  expect(compactIndex % workingRows.compact).toBe(3);
  const fullIndex = repeat * workingRows.full + 3;
  await moveTo(compactIndex);
  await expect.poll(() => offset(compactIndex)).toBeCloseTo(-3, 0);
  await choose("完整");
  await expect(row(fullIndex)).toContainText("方案可以，旧格式那段先不动");
  await expect.poll(() => offset(fullIndex)).toBeCloseTo(-3, 0);

  // Full shows the edit and the file it wrote, then the failed test run, before the interim reply.
  const interim = fullIndex + 4;
  await expect(row(interim)).toContainText("正在把 readFileSync 换成 readline。");
  await moveTo(interim);
  await expect.poll(() => offset(interim)).toBeCloseTo(-3, 0);
  await choose("只看我说的");
  const userTurn = repeat * workingRows.mine + 1;
  await expect(row(userTurn)).toContainText("方案可以，旧格式那段先不动");
  await expect.poll(() => offset(userTurn)).toBeCloseTo(0, 0);

  await scrollTranscript(transcript, "end");
  await expect.poll(distanceFromEnd).toBeLessThan(2);
  await choose("精简");
  await expect.poll(distanceFromEnd).toBeLessThan(2);
});
