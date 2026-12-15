// Conversations read from recorded agent files (fixtures/claude-code, fixtures/codex): the
// registry's adapters parse them, the engine syncs them, and the conversation page reads their
// history and a tool's full output from the files, as in the desktop app (ADR-0013). Their times
// are as the agents wrote them; only the turn Catch ran moves to the server's start.
import { expect, test } from "@playwright/test";

const port = process.env.CATCH_ENGINE_HOME_PORT ?? "4181";

test.beforeEach(async ({ request }) => {
  expect((await request.post(`http://127.0.0.1:${port}/reset`)).status()).toBe(200);
});

test("opening a finished turn from 要处理 shows its Claude Code transcript and marks it seen", async ({
  page,
}) => {
  await page.goto("/");
  const list = page.getByRole("list", { name: /^要处理/ });
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await list.getByRole("button", { name: /^打开「Catch-playground #4 开工计划/ }).click();

  const transcript = page.getByRole("group", { name: "对话记录" });
  await expect(transcript.getByText("看看这个开工计划有没有正确性问题，能不能据此开工")).toBeVisible();
  await expect(transcript.getByText("把结论整理成一份 md 文件，我转给同事")).toBeVisible();
  // The file the agent wrote, from its tool call, and the sub-agent it started.
  await expect(transcript.getByRole("button", { name: /^开工计划评审意见\.md/ })).toBeVisible();
  await page.getByText("子会话 · 1", { exact: true }).click();
  await expect(page.getByRole("button", { name: "子会话 aa11f4d6f3fd3736f" })).toBeVisible();

  // Seeing how the turn ended is the engine's edit: 要处理 stays empty after a reload.
  await page.getByRole("navigation", { name: "页面" }).getByRole("button", { name: "首页" }).click();
  await expect(list).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("list", { name: /^要处理/ })).toHaveCount(0);
});

test("a Codex conversation shows the command that failed and its full output", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await page.getByRole("searchbox").fill("apply_patch");
  // What the user said, as the adapter parsed it from the Codex rollout, leads to its conversation.
  await page
    .getByRole("list", { name: "你说过的话" })
    .getByRole("button", { name: /delete src\/sub\.py with apply_patch/ })
    .click();

  const transcript = page.getByRole("group", { name: "对话记录" });
  await expect(transcript.getByText(/^Create src\/notes\.py with NOTE = 1/)).toBeVisible();
  await expect(transcript.getByText(/ran 1 test and failed: test_add expected 4 but got 3/)).toBeVisible();
  const detail = page.waitForResponse((response) =>
    response.url().endsWith("/__engine/api/chatHistoryDetail"),
  );
  await transcript.getByRole("button", { name: "展开完整输出" }).click();
  expect(await (await detail).json()).toHaveProperty("ok.raw");
  await expect(transcript.getByRole("button", { name: "展开完整输出" })).toHaveCount(0);
  await expect(transcript.getByText("NO TESTS RAN")).toBeVisible();
});
