import { previewSamples } from "./sample";
import { expect, test } from "./test";

test("keeps the prompts return path while browsing other conversations and projects", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "我的提示词" }).click();
  const search = page.getByRole("searchbox", { name: "搜索提示词" });
  await search.fill("50MB");
  const source = page.getByRole("button", { name: /^打开来源对话/ });
  await source.click();
  const back = page.getByRole("button", { name: "返回我的提示词", exact: true });
  await expect(back).toBeVisible();
  await page.getByRole("button", { name: /^资料列表按天分组/ }).click();
  await expect(back).toBeVisible();
  await expect(page.locator("[data-prompt-target]")).toHaveCount(0);
  await page.getByRole("button", { name: "关闭，回到时间轴" }).click();
  await page.getByRole("button", { name: "catch", exact: true }).click();
  await expect(back).toBeVisible();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await back.click();
  await expect(search).toHaveValue("50MB");
  await expect(source).toBeFocused();
});

test("returning from the source preserves the list's reading position", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 500 });
  await page.goto("/");
  await page.getByRole("button", { name: "我的提示词" }).click();
  const prompt = page.getByRole("listitem").filter({ hasText: /超过 50MB 的会话文件不要一次读进内存/ });
  const source = prompt.getByRole("button", { name: /^打开来源对话/ });
  await expect(source).toBeInViewport();
  const list = page.locator(".prompts-scroll");
  const position = () => list.evaluate((element) => (element as unknown as { scrollTop: number }).scrollTop);
  await list.evaluate((element) => {
    (element as unknown as { scrollTop: number }).scrollTop = 80;
  });
  await expect.poll(position).toBe(80);
  await source.press("Enter");
  await page.getByRole("button", { name: "返回我的提示词", exact: true }).press("Enter");
  await expect(source).toBeFocused();
  await expect.poll(position).toBe(80);
});

test("preserves the prompts list while visiting Settings from the conversation", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "我的提示词" }).click();
  const search = page.getByRole("searchbox", { name: "搜索提示词" });
  await search.fill("50MB");
  await page.getByRole("button", { name: "所有项目", exact: true }).click();
  await page.getByRole("menuitemradio", { name: /^catch-playground/ }).click();
  const source = page.getByRole("button", { name: /^打开来源对话/ });
  await source.click();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "来源与项目", exact: true }).click();
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await page.getByRole("button", { name: "返回我的提示词", exact: true }).click();
  await expect(search).toHaveValue("50MB");
  await expect(
    page.getByRole("main").getByRole("button", { name: previewSamples.playgroundProject, exact: true }),
  ).toBeVisible();
  await expect(source).toBeFocused();
});

test("preserves the prompts list when opening Settings directly", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "我的提示词" }).click();
  const search = page.getByRole("searchbox", { name: "搜索提示词" });
  await expect(search).toBeVisible();
  const settings = page.getByRole("button", { name: "设置", exact: true });
  const back = page.getByRole("button", { name: "返回", exact: true });
  const list = page.locator(".prompts-scroll");
  const position = () => list.evaluate((element) => (element as unknown as { scrollTop: number }).scrollTop);
  await list.evaluate((element) => {
    (element as unknown as { scrollTop: number }).scrollTop = 80;
  });
  await expect.poll(position).toBe(80);
  await settings.click();
  await back.click();
  await expect.poll(position).toBe(80);

  await search.fill("50MB");
  await page.getByRole("button", { name: "所有项目", exact: true }).click();
  await page.getByRole("menuitemradio", { name: /^catch-playground/ }).click();
  await settings.click();
  await back.click();
  await expect(search).toHaveValue("50MB");
  await expect(
    page.getByRole("main").getByRole("button", { name: previewSamples.playgroundProject, exact: true }),
  ).toBeVisible();
});

test("can read the original prompt before returning to an active conversation", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
  await page.getByRole("button", { name: "接着做", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "给 Agent 的消息" })).toBeEditable();
  await page.getByRole("button", { name: "我的提示词" }).click();
  const prompt = page.getByRole("listitem").filter({ hasText: /超过 50MB 的会话文件不要一次读进内存/ });
  await prompt.getByRole("button", { name: /^打开来源对话/ }).click();
  await expect(page.locator("[data-prompt-target]")).toBeInViewport();
  const composer = page.getByRole("textbox", { name: "给 Agent 的消息" });
  await expect(composer).toHaveCount(0);
  await page.getByRole("button", { name: "查看实时对话", exact: true }).click();
  await expect(composer).toBeVisible();
  await expect(page.getByRole("button", { name: "返回我的提示词", exact: true })).toBeVisible();
});

test("offers expansion only when a plain prompt is clipped at the current width", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await page.getByRole("button", { name: "我的提示词" }).click();
  const prompt = page.getByRole("listitem").filter({ hasText: "主窗口改成三栏" });
  const body = prompt.locator(".prompt-text");
  const bodyHeight = async () => (await body.boundingBox())!.height;
  const expand = prompt.getByRole("button", { name: /^展开/ });
  await expect(body).toBeVisible();
  await expect(expand).toHaveCount(0);

  await page.setViewportSize({ width: 780, height: 800 });
  await expect(expand).toBeVisible();
  const collapsedHeight = await bodyHeight();
  await expand.click();
  const collapse = prompt.getByRole("button", { name: "收起" });
  await expect(collapse).toHaveAttribute("aria-expanded", "true");
  expect(await bodyHeight()).toBeGreaterThan(collapsedHeight);

  await collapse.click();
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  expect(await bodyHeight()).toBe(collapsedHeight);

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(expand).toHaveCount(0);
});

// Marking a prompt as frequent and copying it runs on the real engine (e2e-engine/prompts.spec.ts).
test("shows a long prompt's code folded until it is expanded", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("navigation", { name: "页面" }).getByRole("button", { name: "我的提示词" }).click();
  await expect(page.getByRole("heading", { name: "我的提示词" })).toBeVisible();
  const samples = page.getByRole("listitem").filter({ hasText: "给 Codex 适配器加几份不同版本的会话样本" });
  await expect(samples.getByText(/‹代码 \d+ 行›/)).toBeVisible();
  await samples.getByRole("button", { name: /^展开/ }).click();
  await expect(samples.locator("pre")).toContainText(/"type":"session_meta"/);
  await samples.getByRole("button", { name: "收起" }).click();
  await expect(samples.getByText(/‹代码 \d+ 行›/)).toBeVisible();
});

test("a search reveals a phrase beyond the two-line prompt preview", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "我的提示词" }).click();
  await page.getByRole("tab", { name: /^常用/ }).click();
  await page.getByRole("searchbox").fill("设计思路");
  const hit = page.locator(".prompt mark");
  await expect(hit).toHaveText("设计思路");
  await expect(hit).toBeInViewport();
  await page.getByRole("button", { name: /^展开/ }).click();
  await expect(hit).toBeInViewport();
  await expect(page.locator(".prompt-match")).toContainText("每个界面下方写上设计思路");
});
