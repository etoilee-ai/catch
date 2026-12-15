// What a conversation shows for what the agent does and how connecting can fail, on the real
// catch-chat: the scripted agent edits a file, runs a failing command, replies with an image, or
// refuses to open the conversation as `POST /control/agent` tells it; `POST /control` holds a call.
import { type APIRequestContext, expect, test } from "@playwright/test";

import { devServerClient } from "../dev-server";
import type { ChatSnapshot } from "../../src/api/chat-api";
import { attention, connectClaude, connectCodex, openCodex, port, send, transcript } from "./live";

async function controlAgent(request: APIRequestContext, data: object) {
  expect((await request.post(`http://127.0.0.1:${port}/control/agent`, { data })).status()).toBe(200);
}

test.beforeEach(async ({ request }) => {
  expect((await request.post(`http://127.0.0.1:${port}/reset`)).status()).toBe(200);
});

test("a turn that edits a file offers its changes", async ({ page }) => {
  await connectClaude(page);
  await send(page, "edit the notes");
  await expect(transcript(page).getByText("Updated notes.md.")).toBeVisible();
  await expect(
    transcript(page)
      .getByRole("group")
      .filter({ hasText: /修改文件 1 次/ }),
  ).toBeVisible();
  await expect(transcript(page).getByText("查看本轮变更")).toBeVisible();
});

test("a command that fails shows its output and exit code", async ({ page }) => {
  await connectClaude(page);
  await send(page, "run the build");
  const command = transcript(page)
    .getByRole("group")
    .filter({ hasText: /^运行命令 .* 失败/ })
    .last();
  await expect(command.getByRole("status").filter({ hasText: "退出码 7" })).toBeVisible();
  await expect(command.getByText("QA-ERROR", { exact: true }).first()).toBeVisible();
});

test("an image the agent replies with can be opened", async ({ page }) => {
  await connectClaude(page);
  await send(page, "show an image");
  await expect(transcript(page).getByRole("button", { name: "查看原图：图片" })).toBeVisible();
});

test("a conversation open in another Codex app stays readable", async ({ page, request }) => {
  await controlAgent(request, { open: "occupied" });
  await openCodex(page);
  await page.getByRole("button", { name: "接着做", exact: true }).click();
  await expect(page.getByRole("heading", { name: "这条对话已在别处打开" })).toBeVisible();
  await expect(page.getByText("对话被占用", { exact: true })).toBeVisible();
  await expect(transcript(page).getByText(/delete src\/sub\.py with apply_patch/)).toBeVisible();
  // Busy elsewhere is not a failure that needs the user.
  await expect(attention(page).getByRole("button", { name: /^(失败了|中断了) · / })).toHaveCount(0);
});

for (const agent of ["Claude Code", "Codex"] as const) {
  test(`${agent} signs in and restores the open conversation and draft`, async ({ page, request }) => {
    await (agent === "Codex" ? connectCodex(page) : connectClaude(page));
    const input = page.getByRole("textbox", { name: "给 Agent 的消息" });
    const engine = devServerClient(port);
    const runtimes = async () => (await engine.call("chatList")) as ChatSnapshot[];
    const original = (await runtimes()).find((runtime) => runtime.phase === "ready")!;
    expect(original.session_id).toBeTruthy();
    const draft = "尚未发送的登录恢复草稿";
    await input.fill(draft);
    await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }).click();
    await page.getByRole("menuitem", { name: "关闭连接", exact: true }).click();
    await controlAgent(request, { open: "login_required" });
    await page.getByRole("button", { name: "接着做", exact: true }).click();
    await expect(page.getByRole("heading", { name: `${agent} 需要登录` })).toBeVisible();
    const prompts: string[] = [];
    page.on("request", (req) => {
      if (req.url().endsWith("/api/chatPrompt")) prompts.push(req.url());
    });
    await page.getByRole("button", { name: `登录 ${agent}`, exact: true }).click();
    await expect
      .poll(async () =>
        (await runtimes()).some(
          (runtime) =>
            runtime.phase === "ready" &&
            runtime.runtime_id !== original.runtime_id &&
            runtime.agent === original.agent &&
            runtime.session_id === original.session_id,
        ),
      )
      .toBe(true);
    await expect(page.getByRole("heading", { name: `${agent} 需要登录` })).toHaveCount(0);
    await expect(input).toHaveValue(draft);
    expect(prompts).toEqual([]);
  });
}

test("a missing CLI keeps the history readable and asks to install it", async ({ page, request }) => {
  await controlAgent(request, { missingCli: ["codex"] });
  await openCodex(page);
  await expect(page.getByRole("heading", { name: "需要安装 Codex CLI" })).toBeVisible();
  await expect(transcript(page).getByText(/delete src\/sub\.py with apply_patch/)).toBeVisible();
});

test("connecting shows it is under way until the agent answers", async ({ page, request }) => {
  await openCodex(page);
  const control = async (data: object) =>
    expect((await request.post(`http://127.0.0.1:${port}/control`, { data })).status()).toBe(200);
  await control({ method: "chatOpen", hold: true });
  await page.getByRole("button", { name: "接着做", exact: true }).click();
  await expect(page.getByRole("button", { name: "正在连接 Agent…" })).toBeDisabled();
  await control({ method: "chatOpen" });
  await expect(page.getByText("已连接", { exact: true })).toBeVisible();
});
