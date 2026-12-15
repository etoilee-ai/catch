import { devServerClient } from "../dev-server";
import { focusWithKeyboard } from "../keyboard-focus";
import { designPort, expect, test } from "./test";
import type { Session } from "../../src/api";

const title = /^把 Codex 适配器改成流式读取/;

for (const locale of ["zh-CN", "en-US"]) {
  test.describe(locale, () => {
    test.use({ locale });

    test("keeps dates and the conversation clock tooltip in a narrow pane", async ({ page }) => {
      const zh = locale === "zh-CN";
      await page.setViewportSize({ width: 900, height: 800 });
      await page.clock.setFixedTime(new Date("2027-01-01T12:00:00+08:00"));
      await page.goto("/");
      await page.getByRole("button", { name: zh ? "全部项目" : "All projects", exact: true }).click();
      await page.getByRole("button", { name: title }).click();
      const time = page.locator(".message-time").first();
      await expect(time).toHaveText(zh ? "15:58" : "3:58 PM");
      await expect(page.locator(".message-day").first()).toHaveText(
        zh ? "2026 年 11 月 17 日 · 周二" : "Tue, Nov 17, 2026",
      );
      await expect
        .poll(async () => {
          const stamp = await time.boundingBox();
          const head = await page.locator(".message-head").first().boundingBox();
          return !!stamp && !!head && stamp.x >= head.x && stamp.x + stamp.width <= head.x + head.width + 1;
        })
        .toBe(true);
      const clock = page.getByRole("img", {
        name: zh ? "会话时间和消息数" : "Conversation time and message count",
      });
      const range = page.locator(".conversation-navigation").getByRole("tooltip");
      await expect(range).toBeHidden();
      await clock.hover();
      await expect(range).toContainText(
        zh ? "2026 年 11 月 17 日 15:58–16:20" : "Nov 17, 2026, 3:58 PM–4:20 PM",
      );
      await expect(range).toContainText(zh ? "你发送了 2 条消息" : "2 messages from you");
      await expect(range).toBeInViewport({ ratio: 1 });
      await expect(clock).toHaveAccessibleDescription(zh ? /你发送了 2 条消息/ : /2 messages from you/);
      await page.mouse.move(0, 0);
      await expect(range).toBeHidden();
      await focusWithKeyboard(clock);
      await expect(range).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(range).toBeHidden();
      await expect(time).toBeVisible();
      await expect(clock).toBeFocused();
    });

    test("refreshes recent activity at minute, hour and local midnight boundaries", async ({ page }) => {
      const zh = locale === "zh-CN";
      const list = (await devServerClient(designPort).call("listSessions", {
        projectId: null,
        agent: null,
        archived: false,
        limit: 100,
      })) as { sessions: Session[] };
      const session = list.sessions.find((s) => s.first_prompt?.startsWith("把 Codex 适配器改成流式读取"))!;
      const at = session.updated_at!;
      await page.clock.install({ time: new Date(at + 59_000) });
      await page.goto("/");
      await page.getByRole("button", { name: zh ? "全部项目" : "All projects", exact: true }).click();
      const row = page
        .locator("li[data-kind='conversation']")
        .filter({ has: page.getByRole("button", { name: title }) });
      const recent = row.locator(".tree-recent");
      await expect(recent).toHaveText(zh ? "刚刚" : "Just now");
      await page.clock.fastForward(1000);
      await expect(recent).toHaveText(zh ? "1分钟前" : "1 minute ago");
      await page.clock.fastForward(59 * 60_000);
      await expect(recent).toHaveText(zh ? "1小时前" : "1 hour ago");
      await page.getByRole("button", { name: title }).click();
      const day = page.locator(".message-day").first();
      await expect(day).toContainText(zh ? "今天" : "Today");
      await page.clock.fastForward(new Date("2026-11-18T00:03:00+08:00").getTime() - (at + 3_600_000));
      await expect(recent).toHaveText(zh ? "昨天" : "Yesterday");
      await expect(day).toContainText(zh ? "昨天" : "Yesterday");
    });
  });
}
