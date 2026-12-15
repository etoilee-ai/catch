// Live chat on the real catch-chat (ADR-0013): catch-dev-server starts Catch's Claude Code chat
// against catch-fake-acp-agent, which reopens the conversation and answers by script. What the
// page shows, and what 要处理 lists while the agent works or asks, comes from catch-chat and the
// engine; the turns it ends go to the writer as on the desktop.
import { expect, test } from "@playwright/test";

import { attention, claudeTitle, connectClaude, port, send } from "./live";

test.beforeEach(async ({ request }) => {
  expect((await request.post(`http://127.0.0.1:${port}/reset`)).status()).toBe(200);
});

test("continuing a conversation streams the agent's reply into it", async ({ page }) => {
  await connectClaude(page);
  await send(page, "hello");
  const transcript = page.getByRole("group", { name: "对话记录" });
  await expect(transcript.getByText("hello", { exact: true })).toBeVisible();
  await expect(transcript.getByText("Received. This is the scripted reply to: hello")).toBeVisible();
});

test("an agent that asks first waits in 要处理 until the user allows it", async ({ page }) => {
  await connectClaude(page);
  await send(page, "run the tests");
  const approval = page.getByRole("region", { name: "需要你的授权" });
  await expect(approval).toContainText("Run npm test");
  await expect(
    attention(page).getByRole("button", { name: new RegExp(`^等你批准 · ${claudeTitle}`) }),
  ).toBeVisible();

  await approval.getByRole("button", { name: "允许一次" }).click();
  await expect(page.getByRole("group", { name: "对话记录" }).getByText("All tests passed.")).toBeVisible();
  await expect(approval).toHaveCount(0);
  await expect(
    attention(page).getByRole("button", { name: new RegExp(`^等你批准 · ${claudeTitle}`) }),
  ).toHaveCount(0);
});

test("stopping a working agent ends its turn", async ({ page }) => {
  await connectClaude(page);
  await send(page, "wait before you answer");
  await expect(page.getByRole("group", { name: "对话记录" }).getByText("Working on it…")).toBeVisible();
  await expect(
    attention(page).getByRole("button", { name: new RegExp(`^进行中 · ${claudeTitle}`) }),
  ).toBeVisible();

  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeVisible();
  await expect(
    attention(page).getByRole("button", { name: new RegExp(`^进行中 · ${claudeTitle}`) }),
  ).toHaveCount(0);
});
