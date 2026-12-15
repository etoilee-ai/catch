// The projects page on the real engine: what the lists, grouping and search show comes from the
// Rust read models, not from rules the in-memory API rewrites (ADR-0013).
import { expect, test, type Page } from "@playwright/test";

/** Chooses a project, or every project, in the rail. */
const openProject = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "页面" }).getByRole("button", { name, exact: true }).click();

const title = "结账页两栏布局";

test.beforeEach(async ({ request }) => {
  const port = process.env.CATCH_ENGINE_PORT ?? "4180";
  expect((await request.post(`http://127.0.0.1:${port}/reset`)).status()).toBe(200);
});

test("browse projects and their conversations", async ({ page }) => {
  await page.goto("/");
  await openProject(page, "全部项目");
  await expect(page.getByRole("heading", { name: "全部项目" })).toBeVisible();

  await openProject(page, "storefront");
  await expect(page.getByRole("heading", { name: "storefront" })).toBeVisible();
  const conversations = page.getByRole("list", { name: "对话" });
  await expect(conversations.getByRole("button", { name: title })).toHaveAttribute(
    "title",
    "第一句：结账页改成两栏：左侧购物车、右侧支付表单，样式沿用 tokens.css。",
  );
  // A conversation without a title shows its first prompt.
  await expect(conversations.getByRole("button", { name: /^登录页在 Safari 上白屏/ })).toBeVisible();

  await openProject(page, "billing");
  await expect(page.getByRole("heading", { name: "billing" })).toBeVisible();
  await expect(conversations.getByRole("button", { name: "账单导出" })).toBeVisible();
  await expect(conversations.getByText(title, { exact: true })).toHaveCount(0);
});

test("finds the same conversation by its title and by words of a later prompt", async ({ page }) => {
  await page.goto("/");
  await openProject(page, "storefront");
  const search = page.getByRole("searchbox", { name: "搜索对话" });
  await search.fill(title);
  // The project's 要处理 strip names the conversation too; the match is the row in its list.
  const match = page.getByRole("list", { name: "对话" }).getByRole("button", { name: new RegExp(title) });
  await expect(match).toBeVisible();
  await search.fill("确实不存在的内容");
  await expect(match).toHaveCount(0);
  // Only the second prompt says this; the in-memory API searches first prompts only.
  await search.fill("优惠券");
  await expect(match).toBeVisible();
});
