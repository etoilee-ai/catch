// 要处理 on the home page puts a turn that waits for the user's approval before the ended ones.
import { expect, test } from "@playwright/test";

import { connectClaude, port, send } from "./live";

test("what needs you leads with a turn waiting for the user's approval", async ({ page, request }) => {
  expect((await request.post(`http://127.0.0.1:${port}/reset`)).status()).toBe(200);
  await connectClaude(page);
  await send(page, "run the tests");
  await expect(page.getByRole("region", { name: "需要你的授权" })).toContainText("Run npm test");
  await page.getByRole("navigation", { name: "页面" }).getByRole("button", { name: "首页" }).click();
  const list = page.getByRole("list", { name: /^要处理/ });
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await expect(list.getByRole("listitem").first()).toContainText("等你批准");
  await expect(list.getByRole("listitem").first()).toContainText("请求权限：Run npm test");
});
