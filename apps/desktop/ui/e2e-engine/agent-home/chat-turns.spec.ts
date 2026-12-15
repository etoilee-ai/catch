// A turn on the real catch-chat, from what the composer sends to how the turn ends: drafts per
// conversation, queued and steered follow-ups, permission requests from 要处理 and their menu,
// stopping, and reconnecting after the agent dies. catch-fake-acp-agent answers by script.
import { expect, test } from "@playwright/test";

import {
  attention,
  claudeTitle,
  composer,
  connectClaude,
  connectCodex,
  continueHere,
  openClaude,
  openCodex,
  port,
  send,
  transcript,
} from "./live";

test.beforeEach(async ({ request }) => {
  expect((await request.post(`http://127.0.0.1:${port}/reset`)).status()).toBe(200);
});

test("composition keeps the draft, Enter sends, and stopping ends the turn", async ({ page }) => {
  await connectClaude(page);
  const input = composer(page);
  await expect(input).toBeFocused();
  await input.fill("**wait** for me");
  await input.dispatchEvent("keydown", {
    key: "Enter",
    code: "Enter",
    keyCode: 229,
    isComposing: true,
    bubbles: true,
  });
  await expect(input).toHaveValue("**wait** for me");
  await expect(page.getByRole("button", { name: "停止", exact: true })).toHaveCount(0);
  await input.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: /^进行中$/ })).toBeVisible();
  const spinner = page.locator(".conversation-working .spinner-ring");
  await expect(spinner).toHaveCSS("animation-name", "spinner-turn");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(spinner).toHaveCSS("animation-name", "none");
  await expect(spinner).toBeVisible();
  await expect(page.locator(".message-said strong")).toHaveText("wait");
  await expect(transcript(page).getByText("Working on it…")).toBeVisible();
  // Claude Code's agent takes no text into a running turn.
  await expect(page.getByRole("button", { name: "发给本轮", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(page.getByText("已连接", { exact: true })).toBeVisible();
  await expect(spinner).toHaveCount(0);
});

test("a working conversation's draft stays with it while another is open", async ({ page }) => {
  await connectCodex(page);
  const input = composer(page);
  await send(page, "wait first");
  await expect(input).toHaveAccessibleDescription("选择发给本轮或排队发送");
  await input.fill("one more edge case");
  await input.press("Enter");
  await input.press("End");
  await input.pressSequentially("50 MB");
  const followUp = "one more edge case\n50 MB";
  await expect(input).toHaveValue(followUp);
  const sent = transcript(page).getByText(/to: one more edge case/);
  await expect(transcript(page).getByText(/one more edge case/)).toHaveCount(0);

  await connectClaude(page);
  await expect(input).toHaveValue("");
  await input.fill("a draft for Claude Code");
  await openCodex(page);
  // A prompt-search result locates the recorded input; returning to live chat keeps its draft.
  const target = page.locator("[data-prompt-target]");
  await expect(target).toContainText("delete src/sub.py with apply_patch");
  await expect(target).toBeInViewport();
  await page.getByRole("button", { name: "查看实时对话", exact: true }).click();
  await expect(input).toHaveValue(followUp);

  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(input).toHaveAccessibleDescription("Enter 发送，Shift+Enter 换行");
  await input.press("Enter");
  await expect(sent).toHaveCount(1);
  await openClaude(page);
  await expect(input).toHaveValue("a draft for Claude Code");
  await openCodex(page);
  await page.getByRole("button", { name: "查看实时对话", exact: true }).click();
  await expect(input).toHaveValue("");
});

test("an agent asking in another conversation is one click away in 要处理", async ({ page }) => {
  await connectClaude(page);
  await send(page, "run the tests");
  await expect(page.getByRole("region", { name: "需要你的授权" })).toBeVisible();
  await openCodex(page);
  const waiting = attention(page).getByRole("button", { name: new RegExp(`^等你批准 · ${claudeTitle}`) });
  await waiting.click();
  await expect(page.getByText("Agent 正在等待你的授权")).toBeVisible();
  await page.getByRole("button", { name: "允许一次", exact: true }).click();
  await expect(transcript(page).getByText("All tests passed.")).toBeVisible();
  await expect(waiting).toHaveCount(0);
});

test("the permission menu offers the agent's lasting choices by keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 480 });
  await connectClaude(page);
  await send(page, "run the tests");
  const request = page.getByRole("region", { name: "需要你的授权" });
  const more = request.getByRole("button", { name: "更多授权选项" });
  const menu = page.getByRole("menu", { name: "更多授权选项" });
  const always = menu.getByRole("menuitem", { name: "Always allow npm test" });
  const never = menu.getByRole("menuitem", { name: "Never allow npm test" });
  await expect(request.getByText("Run npm test", { exact: true })).toHaveCSS("user-select", "text");
  await expect(request.getByRole("button", { name: "允许一次" })).toHaveAttribute(
    "data-variant",
    "secondary",
  );
  await expect(request.getByRole("button", { name: "拒绝" })).toHaveAttribute("data-variant", "secondary");
  await expect(menu).toBeHidden();
  // Scroll events and ResizeObserver follow corrections can arrive after the offset reaches the end.
  // Keep the geometry stable across two frames before opening a menu that closes on scroll.
  const settledAtEnd = () =>
    transcript(page).evaluate(async (element) => {
      const view = element as unknown as { scrollHeight: number; scrollTop: number; clientHeight: number };
      const browser = globalThis as unknown as {
        requestAnimationFrame: (callback: () => void) => void;
      };
      const geometry = () => [view.scrollHeight, view.scrollTop, view.clientHeight].join(",");
      const before = geometry();
      await new Promise<void>((resolve) => {
        browser.requestAnimationFrame(() => browser.requestAnimationFrame(resolve));
      });
      return before === geometry() && view.scrollHeight - view.scrollTop - view.clientHeight <= 1;
    });
  await expect.poll(settledAtEnd).toBe(true);

  await more.press("ArrowDown");
  await expect(always).toBeFocused();
  await expect(menu).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("ArrowDown");
  await expect(never).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "取消请求" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(more).toBeFocused();
  await expect(page.getByText("Agent 正在等待你的授权")).toBeVisible();

  await more.press("Enter");
  await always.click();
  await expect(request).toHaveCount(0);
  await expect(transcript(page).getByText("All tests passed.")).toBeVisible();
});

test("cancelling the permission request ends the turn", async ({ page }) => {
  await connectClaude(page);
  await send(page, "run the tests");
  const request = page.getByRole("region", { name: "需要你的授权" });
  await request.getByRole("button", { name: "更多授权选项" }).click();
  await page.getByRole("menuitem", { name: "取消请求" }).click();
  await expect(request).toHaveCount(0);
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeVisible();
  await expect(transcript(page).getByText("All tests passed.")).toHaveCount(0);
});

test("an agent that died while the user was elsewhere reconnects from 要处理", async ({ page }) => {
  await connectClaude(page);
  await send(page, "crash now");
  await openCodex(page);
  const interrupted = attention(page).getByRole("button", { name: new RegExp(`^中断了 · ${claudeTitle}`) });
  await expect(interrupted).toContainText("连接断开：Agent 连接已关闭");
  await interrupted.click();
  await page.getByRole("button", { name: "重新连接", exact: true }).click();
  await expect(interrupted).toHaveCount(0);
  await expect(composer(page)).toBeFocused();
  await page.keyboard.type("go on");
  await expect(composer(page)).toHaveValue("go on");
});

test("a queued follow-up is kept unsent when the turn stops and can go back to the composer", async ({
  page,
}) => {
  await connectClaude(page);
  const input = composer(page);
  await send(page, "wait for the report");
  await input.fill("check the report.");
  await page.getByRole("button", { name: "排队发送", exact: true }).click();
  await expect(input).toHaveValue("");
  const queue = page.getByRole("list", { name: "追发消息" });
  await queue.getByRole("button", { name: "编辑排队消息", exact: true }).click();
  await queue.getByRole("textbox", { name: "编辑排队消息", exact: true }).fill("check the old format.");
  await queue.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(queue.getByText("未发送", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文", exact: true }).click();
  await page.getByRole("menuitem", { name: "关闭连接", exact: true }).click();
  const restore = queue.getByRole("button", { name: "放回输入框", exact: true });
  await expect(restore).toBeDisabled();
  await expect(queue.getByText("check the old format.", { exact: true })).toBeVisible();
  await continueHere(page);
  await restore.click();
  await expect(input).toHaveValue("check the old format.");
  await expect(transcript(page).getByText("check the old format.", { exact: true })).toHaveCount(0);
});

test("text sent into the running turn reaches it while the queue waits", async ({ page }) => {
  await connectCodex(page);
  const input = composer(page);
  await send(page, "wait while I add notes");
  await input.fill("after this turn, check the report");
  await page.getByRole("button", { name: "排队发送", exact: true }).click();
  await input.fill("also cover empty files");
  await page.getByRole("button", { name: "发给本轮", exact: true }).click();
  await expect(transcript(page).getByText("also cover empty files", { exact: true })).toBeVisible();
  await expect(transcript(page).getByText("Noted, in this turn: also cover empty files")).toBeVisible();
  await expect(
    page.getByRole("list", { name: "追发消息" }).getByText("after this turn, check the report"),
  ).toBeVisible();
});
