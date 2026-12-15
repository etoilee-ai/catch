import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { control, expect, homeDir, test } from "./test";

test("focuses shared search inputs from their icon and padding, including while searching", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  const input = page.getByRole("searchbox", { name: "搜索内容" });
  const field = page.locator(".search-field").filter({ has: input });
  const category = page.getByRole("button", { name: "全部", exact: true });
  await category.focus();
  await field.locator("svg").click();
  await expect(input).toBeFocused();
  await category.focus();
  await field.click({ position: { x: 2, y: 2 } });
  await expect(input).toBeFocused();
  await input.fill("Codex");
  await expect(page.locator(".search-results")).toBeVisible();
  // The engine holds the next search, so its word stays the one being searched for.
  await control({ method: "search", hold: true });
  await input.fill("catch");
  const status = field.getByRole("status", { name: "正在搜索“catch”" });
  await expect(status).toBeVisible();
  await category.focus();
  await status.click();
  await expect(input).toBeFocused();
  await expect(input).toHaveAccessibleName("搜索内容");

  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  const board = page.getByRole("searchbox", { name: "搜索对话" });
  await page.locator(".search-field").filter({ has: board }).locator("svg").click();
  await expect(board).toBeFocused();
});

test("keeps the search and categories fixed while results scroll", async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 480 });
  await page.goto("/");
  await page.getByRole("button", { name: "搜索", exact: true }).click();

  const search = page.getByRole("main");
  const input = search.getByRole("searchbox", { name: "搜索内容" });
  const categories = search.getByRole("group", { name: "搜索分类" });
  const project = search.getByRole("list", { name: "项目" }).getByRole("listitem").first();
  const artifact = search.getByRole("list", { name: "资料" }).getByRole("listitem").first();
  await input.fill("catch");
  await expect(project).toBeInViewport({ ratio: 1 });
  await expect(artifact).toBeInViewport({ ratio: 1 });

  await input.fill("的");
  await search.getByRole("button", { name: "查看更多「你说过的话」结果" }).click();
  await expect(categories.getByRole("button", { name: "你说过的话", pressed: true })).toBeFocused();
  await expect(input).toHaveValue("的");
  const prompts = search.getByRole("list", { name: "你说过的话" }).getByRole("listitem");
  const firstPrompt = prompts.first();
  const lastPrompt = prompts.last();
  await expect(firstPrompt).toBeInViewport({ ratio: 1 });
  await expect(lastPrompt).not.toBeInViewport({ ratio: 1 });
  const positions = await Promise.all([input.boundingBox(), categories.boundingBox()]);

  await lastPrompt.scrollIntoViewIfNeeded();
  await expect(lastPrompt).toBeInViewport({ ratio: 1 });
  await expect(firstPrompt).not.toBeInViewport({ ratio: 1 });
  await expect.poll(() => Promise.all([input.boundingBox(), categories.boundingBox()])).toEqual(positions);
});

test("keeps a body match visible beside the preview and locates its text", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  const input = page.getByRole("searchbox", { name: "搜索内容" });
  await input.fill("目标用户");
  const row = page.getByRole("list", { name: "资料" }).getByRole("button", { name: /PRD.md/ });
  const mark = row.locator("mark");
  await expect(mark).toHaveText("目标用户");
  await row.click();
  const pane = page.getByRole("region", { name: "资料预览" });
  await expect(pane.getByRole("heading", { name: /目标用户/ })).toBeVisible();
  await expect(mark).toBeInViewport({ ratio: 1 });
  const hit = pane.locator("[data-reading-match]");
  await expect(hit).toHaveText("2. 目标用户");
  await expect(hit).toBeInViewport();
  await page.setViewportSize({ width: 760, height: 600 });
  await expect(hit).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
  await input.fill("PRD.md");
  await expect(row.locator("mark").first()).toBeVisible();
  await expect(row).toBeEnabled();
  await row.click();
  await expect(pane.getByRole("heading", { name: /目标用户/ })).toBeVisible();
  await expect(hit).toHaveCount(0);
});

test("a deep body hit survives layout, and a local find takes over without losing the reader's place", async ({
  page,
}) => {
  const path = join(await homeDir(), "Downloads/示例/client/catch-playground/docs/PRD.md");
  const original = await readFile(path, "utf8");
  try {
    await page.goto("/");
    await page.getByRole("button", { name: "搜索", exact: true }).click();
    await page.getByRole("searchbox").fill("目标用户");
    const row = page.getByRole("list", { name: "资料" }).getByRole("button", { name: /PRD.md/ });
    await expect(row.locator("mark")).toHaveText("目标用户");
    await writeFile(path, "段落。\n\n".repeat(60) + original + "\n\n" + "附录。\n\n".repeat(50));
    await row.click();
    const pane = page.getByRole("region", { name: "资料预览" });
    const hit = pane.getByRole("heading", { name: /目标用户/ });
    await expect(hit).toBeInViewport();
    await pane.getByRole("combobox").selectOption({ label: "回到开头" });
    await expect(hit).not.toBeInViewport();
    await pane.getByRole("button", { name: "在正文中查找" }).click();
    await pane.getByRole("searchbox").fill("目标用户");
    await expect(hit).toBeInViewport();
    await pane.getByRole("button", { name: "回到查找前" }).click();
    await expect(hit).not.toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(row).toBeFocused();
  } finally {
    await writeFile(path, original);
  }
});
