import { expectVerticallyAligned } from "../support/alignment";
import { isolatedCodex, previewSamples } from "./sample";
import { expect, startOver, test } from "./test";

test.use({ locale: "en-US", timezoneId: "Asia/Shanghai" });

test("aligns the split-pane controls without spending extra rows", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 });
  await page.goto("/");
  await page.getByRole("button", { name: previewSamples.playgroundProject, exact: true }).click();
  await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();

  const focus = page.locator(".conversation-focus-action button");
  const close = page.getByRole("button", { name: "Close, back to the timeline" });
  const find = page.getByRole("button", { name: "Find in conversation" });
  const source = page.locator(".conversation-source-facts");
  await expect(find).toBeVisible();
  const mode = page.locator(".conversation-header .segmented");
  const resume = page.locator(".conversation-header .split-button");
  await expectVerticallyAligned(resume, focus);
  await expectVerticallyAligned(focus, close);
  const selector = page.getByRole("button", { name: "Compact", exact: true });
  await expectVerticallyAligned(selector, resume);
  await expect(mode).toBeHidden();
  // The split pane can still be expanding when its controls first become visible.
  await expect
    .poll(async () => {
      const [findBox, sourceBox] = await Promise.all([find.boundingBox(), source.boundingBox()]);
      if (!findBox || !sourceBox) return Infinity;
      return Math.abs(findBox.y + findBox.height / 2 - sourceBox.y - sourceBox.height / 2);
    })
    .toBeLessThan(4);

  await page.setViewportSize({ width: 1001, height: 720 });
  await selector.click();
  const current = page.getByRole("menuitemradio", { name: "Compact" });
  await expect(current).toBeChecked();
  await expect(current).toBeFocused();
  await current.press("ArrowDown");
  const mine = page.getByRole("menuitemradio", { name: "Only what I said" });
  await expect(mine).toBeFocused();
  await mine.press("Enter");
  const selected = page.getByRole("button", { name: "Only what I said", exact: true });
  await expect(selected).toBeFocused();
  await expectVerticallyAligned(selected, resume);
  await expect(selected).toBeInViewport({ ratio: 1 });
  await selected.press("Enter");
  await expect(mine).toBeChecked();
  await mine.press("Escape");
  await expect(selected).toBeFocused();

  await page.setViewportSize({ width: 1280, height: 720 });
  const radio = page.getByRole("radio", { name: "Only what I said" });
  await expect(radio).toBeChecked();
  await expect(radio).toBeFocused();
  await expect(selected).toHaveCount(0);
  await expectVerticallyAligned(mode, resume);
  await expectVerticallyAligned(resume, close);
  await focus.click();
  await expect(page.locator(".board")).toHaveAttribute("data-chat-layout", "focus");
  await focus.click();
  await expect(page.locator(".board")).toHaveAttribute("data-chat-layout", "auto");
  await find.click();
  await expect(page.getByRole("searchbox", { name: "Find in conversation" })).toBeFocused();
});

test("keeps the narrow project list readable and restores the inline duration in a wider window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 480 });
  await page.goto("/");
  await page.getByRole("button", { name: previewSamples.playgroundProject, exact: true }).click();
  const conversation = page.getByRole("button", {
    name: /^把 Codex 适配器改成流式读取.*2 turns · 22 minutes/,
  });
  const title = conversation.locator(".tree-conversation-name");
  const meta = conversation.locator(".tree-meta").first();
  const search = page.getByRole("searchbox", { name: "Search conversations" });
  await expect(search).toHaveAttribute("placeholder", "Titles or your prompts");
  await expect(meta).toHaveAttribute("title", "2 turns · 22 minutes");
  expect((await title.boundingBox())!.width).toBeGreaterThan(145);
  expect((await meta.boundingBox())!.width).toBeLessThan(55);

  await page.setViewportSize({ width: 1280, height: 800 });
  expect((await meta.boundingBox())!.width).toBeGreaterThan(85);
  await search.fill("Codex");
  await expect(conversation.locator(".tree-hits")).toBeVisible();
});

test("fits the source path before the warning and sync status in a narrow window", async ({ page }) => {
  await startOver({ faults: isolatedCodex });
  await page.setViewportSize({ width: 720, height: 480 });
  await page.goto("/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Sources and projects", exact: true }).click();
  // Codex's sessions, then its archive, which this sample does not have.
  const path = page.locator("code.settings-path").filter({ hasText: "~/.codex/sessions" });
  const warning = page.getByRole("button", { name: /2 records can.t be read/ });
  await expect(path).toBeVisible();
  // The warning and the sync status go to the row below, so the path has the row's whole width.
  const widest = await path.evaluate((node) =>
    Math.max(
      ...Array.from(
        (node as unknown as { getClientRects: () => ArrayLike<{ width: number }> }).getClientRects(),
        (rect) => rect.width,
      ),
    ),
  );
  const column = (await page.locator(".settings-row-main").filter({ has: path }).boundingBox())!;
  expect(widest).toBeGreaterThan(column.width * 0.9);
  const pathBox = (await path.boundingBox())!;
  const warningBox = (await warning.boundingBox())!;
  expect(warningBox.y).toBeGreaterThan(pathBox.y + pathBox.height);
  await warning.click();
  await expect(warning).toHaveAttribute("aria-expanded", "true");
  await warning.click();
  await expect(warning).toHaveAttribute("aria-expanded", "false");
});
