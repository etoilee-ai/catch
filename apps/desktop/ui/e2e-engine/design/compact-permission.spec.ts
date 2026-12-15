import { composer, continueHere, send } from "../support/chat";
import { openStreamingConversation } from "./sample";
import { expect, test } from "./test";

test("keeps permission and follow-up controls reachable in a short window", async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 480 });
  await page.goto("/");
  await openStreamingConversation(page);
  await continueHere(page);
  await send(page, "run the tests");
  const permission = page.getByRole("region", { name: "需要你的授权" });
  await expect(permission).toBeVisible();
  await expect(permission.locator(".chat-permission-target")).toBeInViewport({ ratio: 1 });
  for (const name of ["允许一次", "拒绝", "停止", "发给本轮", "排队发送"]) {
    await expect(page.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
  }
  await expect(composer(page)).toBeInViewport({ ratio: 1 });
  await permission.getByRole("button", { name: "拒绝" }).click();
  await expect(permission).toBeHidden();
  await expect(composer(page)).toBeInViewport({ ratio: 1 });
});
