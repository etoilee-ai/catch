import type { Locator } from "@playwright/test";
import { openStreamingConversation, previewSamples } from "./sample";
import { expect, test } from "./test";

for (const from of ["row", "preview"] as const) {
  test(`locates and pulses the artifact from the ${from}, then returns to the list`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 560 });
    await page.goto("/");
    await page.getByRole("button", { name: "资料", exact: true }).click();
    const title = page.getByRole("button", { name: previewSamples.streamingPlanTitle, exact: true });
    if (from === "preview") await title.click();
    const origin =
      from === "preview"
        ? page.getByRole("region", { name: "资料预览" })
        : page.getByRole("listitem").filter({ has: title });
    await origin.getByRole("button", { name: "打开关联会话" }).click();
    const card = page.locator(".message-artifact[data-artifact-target]");
    await expect(card).toHaveText(new RegExp(previewSamples.streamingPlanTitle));
    await expect(card).toBeInViewport({ ratio: 1 });
    await expect.poll(() => animationOf(card)).toBe("source-target-pulse");
    await expect(card).toHaveCount(0, { timeout: 5_000 });
    await page.getByRole("button", { name: "返回资料", exact: true }).click();
    await expect(title).toBeVisible();
  });
}

test("locates the artifact from its project preview in a narrow window with reduced motion", async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 650 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(`^${previewSamples.streamingPlanTitle}`) }).click();
  await page.locator(".preview-conversation").click();
  const card = page.locator(".message-artifact[data-artifact-target]");
  await expect(card).toBeInViewport({ ratio: 1 });
  await expect.poll(() => animationOf(card)).toBe("none");
  // The pulse should cover the card's existing border, leaving just one visible line.
  await expect(card).toHaveCSS("border-width", "1px");
  await expect(card).toHaveCSS("inset", "-1px", { pseudo: "after" });
  await page.getByRole("radio", { name: "只看我说的", exact: true }).click();
  await expect(card).toBeVisible();
  await expect(page.getByRole("radio", { name: "只看我说的", exact: true })).toBeChecked();
});

test("opens the recorded artifact even when the conversation is already connected", async ({ page }) => {
  await page.goto("/");
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "接着做", exact: true }).click();
  const composer = page.getByRole("textbox", { name: "给 Agent 的消息" });
  await expect(composer).toBeEditable();
  await page.getByRole("button", { name: "资料", exact: true }).click();
  const title = page.getByRole("button", { name: previewSamples.streamingPlanTitle, exact: true });
  await page
    .getByRole("listitem")
    .filter({ has: title })
    .getByRole("button", { name: "打开关联会话" })
    .click();
  await expect(page.locator(".message-artifact[data-artifact-target]")).toBeInViewport({ ratio: 1 });
  await expect(composer).toHaveCount(0);
  await page.getByRole("button", { name: "查看实时对话", exact: true }).click();
  await expect(composer).toBeVisible();
});

function animationOf(card: Locator) {
  return card.evaluate((element) => {
    const browser = globalThis as unknown as {
      getComputedStyle(element: unknown, pseudo: string): { animationName: string };
    };
    return browser.getComputedStyle(element, "::after").animationName;
  });
}
