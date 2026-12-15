import { composer, continueHere, send } from "../support/chat";
import { openStreamingConversation } from "./sample";
import { control, expect, test } from "./test";

for (const state of ["history", "idle", "draft", "permission", "running"] as const) {
  test(`settled project search protects work and dismisses only idle panes: ${state}`, async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 720 });
    await page.goto("/");
    await openStreamingConversation(page);
    const pane = page.getByRole("region", { name: "对话", exact: true });
    const input = page.getByRole("searchbox", { name: "搜索对话" });
    const notice = page.getByText("当前对话不在搜索结果中", { exact: true });
    if (state !== "history") await continueHere(page);
    if (state === "draft") await composer(page).fill("保留这句话");
    if (state === "permission" || state === "running") {
      await send(page, state === "permission" ? "run the tests" : "wait before you answer");
      await expect(
        page.getByRole("button", { name: state === "permission" ? "允许一次" : "停止" }),
      ).toBeVisible();
    }
    await control({ method: "searchConversations", hold: true });
    await input.fill("适配器");
    await expect(page.locator(".tree-hits")).toHaveCount(0);
    await expect(pane).toBeVisible();
    await expect(notice).toBeHidden();
    await control({ method: "searchConversations" });
    await expect(page.locator(".tree-hits").first()).toBeVisible();
    await expect(pane).toBeVisible();
    await input.fill("no-such-text");
    await expect(page.getByText(/没有说过.*no-such-text/)).toBeVisible();
    if (state === "history" || state === "idle") {
      await expect(pane).toBeHidden();
      await expect(input).toBeFocused();
      await input.clear();
      await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
      if (state === "idle") await expect(composer(page)).toBeEditable();
      return;
    }
    await expect(notice).toBeVisible();
    if (state === "draft") await expect(composer(page)).toHaveValue("保留这句话");
    if (state === "permission") await expect(page.getByRole("button", { name: "拒绝" })).toBeVisible();
    await page.setViewportSize({ width: 720, height: 480 });
    await expect(pane.locator(".conversation-context strong")).toContainText("流式读取");
    await page.setViewportSize({ width: 1100, height: 720 });
    await input.clear();
    await expect(notice).toBeHidden();
    await expect(pane).toBeVisible();
  });
}

test("artifact search closes an excluded preview only after results arrive", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "资料", exact: true }).click();
  const input = page.getByRole("searchbox", { name: "搜索资料" });
  const preview = page.getByRole("region", { name: "资料预览" });
  await input.fill("目标用户");
  await page.getByRole("button", { name: /Catch Playground MVP/ }).click();
  await expect(preview).toBeVisible();
  await control({ method: "searchArtifacts", hold: true });
  await input.fill("issues");
  await expect(page.getByRole("list", { name: "正在搜索资料" })).toBeVisible();
  await expect(preview).toBeVisible();
  await control({ method: "searchArtifacts" });
  await expect(page.getByRole("button", { name: "issues.csv" })).toBeVisible();
  await expect(preview).toBeHidden();
  await expect(input).toBeFocused();
  await input.clear();
  await expect(preview).toBeHidden();
});

test("search results support explicit keyboard selection and escape", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  const input = page.getByRole("searchbox");
  await input.fill("Codex");
  const first = page.locator(".search-list button").first();
  await expect(first).toBeVisible();
  await input.press("ArrowDown");
  await expect(first).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".search-list button").nth(1)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Escape");
  await expect(input).toBeFocused();
  await input.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "资料预览" })).toBeVisible();
});

for (const width of [1280, 720]) {
  test(`opening a global title hit brings its selected project row into view at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 440 });
    await page.goto("/");
    await page.getByRole("button", { name: "搜索", exact: true }).click();
    await page.getByRole("searchbox").fill("正式 PRD");
    await page
      .getByRole("list", { name: "对话", exact: true })
      .getByRole("button", { name: /写 MVP/ })
      .click();
    if (width === 720) await page.getByRole("button", { name: "会话列表" }).click();
    const selected = page.locator('.tree-row[aria-current="true"]');
    await expect(selected).toContainText("写 MVP 的正式 PRD");
    await expect(selected).toBeInViewport({ ratio: 1 });
    await page.getByRole("button", { name: "返回搜索结果" }).click();
    await expect(page.getByRole("searchbox")).toHaveValue("正式 PRD");
  });
}
