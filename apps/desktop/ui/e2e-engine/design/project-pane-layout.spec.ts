import { expectVerticallyAligned } from "../support/alignment";
import { previewSamples } from "./sample";
import type { Page } from "@playwright/test";
import { expect, test } from "./test";

async function openProject(page: Page, name: string = previewSamples.playgroundProject) {
  await page.goto("/");
  await page.getByRole("navigation", { name: "页面" }).getByRole("button", { name, exact: true }).click();
}

const firstConversation = (page: Page) => page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ });

const closePanel = (page: Page) => page.getByRole("button", { name: "关闭，回到时间轴", exact: true });

for (const project of [previewSamples.playgroundProject, "全部项目"]) {
  test(`closing a detail pane restores the timeline in ${project}`, async ({ page }) => {
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));
    await page.setViewportSize({ width: 1100, height: 720 });
    await openProject(page, project);
    const timeline = page.locator(".tree-head .tree-timeline");
    await expect(timeline).toBeVisible();
    const fullWidth = await timeline.boundingBox();
    const artifact = page.getByRole("button", { name: /^Codex 适配器流式读取方案/ });
    await expect.poll(() => artifact.boundingBox()).toEqual(await artifact.locator("..").boundingBox());
    const entries = [firstConversation(page), artifact, firstConversation(page)];

    for (const entry of entries) {
      await entry.click();
      await expect(timeline).toHaveCount(0);
      await expect(page.getByRole("separator", { name: "拖动调整宽度" })).toBeVisible();
      await closePanel(page).click();
      await expect.poll(() => timeline.boundingBox()).toEqual(fullWidth);
    }
    expect(failures).toEqual([]);
  });
}

test("the timeline keeps usable space when the window is narrow", async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 600 });

  await openProject(page);
  const axis = page.locator(".tree-head .tree-timeline");
  const marker = axis.locator(".timeline-now-label");
  const initial = await axis.boundingBox();
  expect(initial?.width).toBeGreaterThan(150);
  await expect(marker).toHaveCSS("white-space", "nowrap");
  await expect(marker).toBeInViewport({ ratio: 1 });
  const ticks = axis.locator(".timeline-tick:visible");
  const header = page.locator(".tree-head");
  await expect(header).toHaveCSS("height", "30px");

  await firstConversation(page).click();
  await page.getByRole("button", { name: "会话列表", exact: true }).click();
  await expect(firstConversation(page)).toBeVisible();
  await page.getByRole("button", { name: "回到对话", exact: true }).click();
  await closePanel(page).click();
  await expect.poll(() => axis.boundingBox()).toEqual(initial);
  for (const range of ["今天", "近 3 天", "近 7 天"]) {
    await page.getByRole("radio", { name: range, exact: true }).click();
    if (range !== "今天") {
      await expect(ticks.filter({ hasText: /^今天$/ })).toBeVisible();
    }
    const clock = (await marker.boundingBox())!;
    const marks = await Promise.all((await ticks.all()).map((tick) => tick.boundingBox()));
    expect(marks.length).toBeGreaterThan(1);
    for (const mark of marks) {
      expect(mark!.y + mark!.height / 2).toBeCloseTo(clock.y + clock.height / 2, 0);
      expect(mark!.x + mark!.width <= clock.x + 1 || mark!.x >= clock.x + clock.width - 1).toBe(true);
    }
    for (let index = 1; index < marks.length; index++) {
      const previous = marks[index - 1]!;
      expect(marks[index]!.x).toBeGreaterThanOrEqual(previous.x + previous.width - 1);
    }
  }
});

test("dragging the divider leaves room for the conversation and does not select text", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 });
  await openProject(page);
  const chat = firstConversation(page);
  await chat.click();
  const splitter = page.getByRole("separator", { name: "拖动调整宽度" });
  const mode = page.locator(".conversation-header .segmented");
  const resume = page.locator(".conversation-header .split-button");
  const focus = page.locator(".conversation-focus-action button");
  await expectVerticallyAligned(mode, resume);
  await expectVerticallyAligned(resume, focus);
  await expectVerticallyAligned(focus, closePanel(page));
  const divider = (await splitter.boundingBox())!;
  const x = divider.x + divider.width / 2;
  const y = divider.y + divider.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(1060, y, { steps: 12 });
  await page.mouse.up();
  const pane = page.locator(".conversation-pane");
  const dividerWidth = () =>
    page
      .locator(".board-tree")
      .evaluate((element) => String((element as unknown as { clientWidth: number }).clientWidth));
  const width = async () => (await pane.boundingBox())?.width;
  expect((await splitter.boundingBox())!.x).toBeGreaterThan(divider.x);
  await expect(splitter).toHaveAttribute("aria-valuenow", await dividerWidth());
  expect(await width()).toBeGreaterThanOrEqual(320);
  await expect(closePanel(page)).toBeInViewport({ ratio: 1 });
  const selector = page.getByRole("button", { name: "精简", exact: true });
  await expect(selector).toBeInViewport({ ratio: 1 });
  await expect(mode).toBeHidden();
  expect(
    await page.evaluate(() => {
      const browser = globalThis as unknown as { getSelection(): { toString(): string } | null };
      return browser.getSelection()?.toString() ?? "";
    }),
  ).toBe("");

  await expectVerticallyAligned(resume, focus);
  await expectVerticallyAligned(focus, closePanel(page));
  await expectVerticallyAligned(selector, resume);
  await page.setViewportSize({ width: 1000, height: 720 });
  await expect(splitter).toHaveAttribute("aria-valuenow", await dividerWidth());
  expect(await width()).toBeGreaterThanOrEqual(320);
  await expect(closePanel(page)).toBeInViewport({ ratio: 1 });
  const boundedWidth = (await width())!;
  await splitter.press("ArrowLeft");
  await expect(splitter).toHaveAttribute("aria-valuenow", await dividerWidth());
  expect(await width()).toBeGreaterThan(boundedWidth);
  await closePanel(page).click();
  await chat.click();
  expect(await width()).toBeGreaterThanOrEqual(320);
});
