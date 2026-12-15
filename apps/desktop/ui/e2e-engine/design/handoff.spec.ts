import { expect, test } from "./test";

test("switch agent only after the final redacted preview", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  await page.getByRole("button", { name: /^资料列表按天分组/ }).click();
  await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }).click();
  await expect(page.getByRole("menuitem", { name: "在终端继续" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "换个 Agent 接着做" }).click();
  await page.getByLabel("编辑上下文").fill("处理资料分组 API_TOKEN=secretvalue123");
  await page.getByLabel("给新 Agent 的指令（选填）").fill("先列出分组规则");
  await page.getByRole("button", { name: "脱敏并预览" }).click();
  await expect(page.getByRole("heading", { name: "确认最终发送内容" })).toBeVisible();
  await expect(page.getByText(/secretvalue123/)).toHaveCount(0);
  await page.getByRole("button", { name: "发送并开始" }).click();
  await expect(page.getByRole("textbox", { name: "给 Agent 的消息" })).toBeEditable();
  // Only the instruction is shown as what the user said; the carried context is folded apart.
  await expect(page.locator("article[data-sender=user]").getByText("先列出分组规则")).toBeVisible();
  const context = page.getByText(/处理资料分组 API_TOKEN=\[REDACTED\]/);
  await expect(context).toBeHidden();
  await page.getByText("接力上下文", { exact: true }).click();
  await expect(context).toBeVisible();
});
