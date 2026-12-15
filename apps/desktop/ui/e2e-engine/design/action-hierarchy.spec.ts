// Which actions a conversation offers first when its context grows long or connecting fails, on the
// real engine: handoffs are prepared by catch-chat, and the failure is one `chatOpen` answers.
import { composer } from "../support/chat";
import { openStreamingConversation } from "./sample";
import { control, expect, test } from "./test";

type ScrollBox = { scrollHeight: number; clientHeight: number; scrollTop: number };

test("keeps long handoff previews readable with their actions visible in a short window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 540 });
  await page.goto("/");
  await openStreamingConversation(page);
  const more = page.getByRole("button", { name: "换个 Agent 接着做或复制上下文", exact: true });
  await more.click();
  await page.getByRole("menuitem", { name: "换个 Agent 接着做", exact: true }).click();
  await expect(more).toHaveCount(0);
  const input = page.getByRole("textbox", { name: "编辑上下文" });
  await expect(input).toBeEnabled();
  const original = await input.inputValue();
  const context = Array.from({ length: 30 }, () => original).join("\n\n");
  await input.fill(context);
  await page.getByRole("button", { name: "脱敏并预览" }).click();
  const preview = page.locator(".chat-handoff .chat-unsent");
  await expect(preview).toBeVisible();
  expect(
    await preview.evaluate(
      (el) => (el as unknown as ScrollBox).scrollHeight > (el as unknown as ScrollBox).clientHeight,
    ),
  ).toBe(true);
  const start = page.getByRole("button", { name: "发送并开始", exact: true });
  const before = await start.boundingBox();
  await preview.focus();
  await page.keyboard.press("ControlOrMeta+End");
  await preview.evaluate(
    (el) => ((el as unknown as ScrollBox).scrollTop = (el as unknown as ScrollBox).scrollHeight),
  );
  await expect.poll(() => start.boundingBox()).toEqual(before);
  expect(before!.y + before!.height).toBeLessThanOrEqual(540);
  await page.getByRole("button", { name: "返回编辑" }).click();
  await expect(input).toHaveValue(context);
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(more).toBeVisible();
  await expect(page.locator(".transcript")).toBeVisible();
});

test("collapses technical failures while keeping history and reconnection available", async ({ page }) => {
  // The connection fails with the system's own words, as catch-chat reports a failure it has no
  // sentence for.
  await control({
    method: "chatOpen",
    error: { kind: "failed", message: "Connection closed", retryable: true },
  });
  await page.goto("/");
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "接着做", exact: true }).click();
  const details = page.locator(".reopen-failed").getByRole("button", { name: "详情", exact: true });
  await expect(details).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText("Connection closed", { exact: true })).toHaveCount(0);
  await expect(page.locator(".transcript")).toBeVisible();
  await details.click();
  await expect(
    page.locator(".reopen-failed .details-block").getByText("Connection closed", { exact: true }),
  ).toBeVisible();
  await control({ method: "chatOpen" });
  await page.getByRole("button", { name: "重新连接", exact: true }).click();
  await expect(composer(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "接着做", exact: true })).toHaveCount(0);
});
