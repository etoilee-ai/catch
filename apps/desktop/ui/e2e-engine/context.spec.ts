// Copied context on the real engine: the Markdown comes from Rust with secrets masked, and the UI
// says how many it masked (FR-18). The fixture's billing prompt holds a test key.
import { expect, test, type Response } from "@playwright/test";

const key = "sk-proj-abcdefghijklmnopqrstuv";

test.beforeEach(async ({ request }) => {
  const port = process.env.CATCH_ENGINE_PORT ?? "4180";
  expect((await request.post(`http://127.0.0.1:${port}/reset`)).status()).toBe(200);
});

/** The Markdown the engine answered with, as the UI received it, and how many secrets it masked. */
async function context(response: Response): Promise<{ markdown: string; masked: number }> {
  return ((await response.json()) as { ok: { markdown: string; masked: number } }).ok;
}

test("copies the project's and the conversation's context with the key masked", async ({ page }) => {
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "页面" })
    .getByRole("button", { name: "billing", exact: true })
    .click();
  const conversation = page.getByRole("list", { name: "对话" }).getByRole("button", { name: "账单导出" });

  await conversation.focus();
  const project = page.waitForResponse("**/__engine/api/projectContext");
  await page.keyboard.press("ControlOrMeta+c");
  // The prompt shows twice: as what the project is for and among its latest conversations.
  const copied = await context(await project);
  expect(copied.markdown).toContain("给账单页加一个导出 CSV 的按钮");
  expect(copied.markdown).not.toContain(key);
  expect(copied.masked).toBe(2);
  await expect(page.getByText("已打码 2 处，粘贴前请检查")).toBeVisible();

  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "对话" })).toBeVisible();
  await conversation.focus();
  const session = page.waitForResponse("**/__engine/api/sessionContext");
  await page.keyboard.press("ControlOrMeta+c");
  const turn = await context(await session);
  expect(turn.markdown).not.toContain(key);
  expect(turn.masked).toBe(1);
  await expect(page.getByText("已复制对话上下文。已打码 1 处，粘贴前请检查")).toBeVisible();
});
