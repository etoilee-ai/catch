import { focusWithKeyboard } from "../keyboard-focus";
import { expect, test } from "./test";

test("message dates agree across search, transcript modes, and full-date tooltips", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-11-18T16:38:00+08:00"));
  await page.goto("/");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await page.getByRole("searchbox").fill("流式读取");
  const hits = page.getByRole("list", { name: "你说过的话", exact: true });
  await expect(hits).toContainText("11 月 17 日 15:58");
  await hits.getByRole("button").first().click();
  const time = page.locator(".message-time").first();
  await expect(time).toHaveText("15:58");
  await time.click();
  await page.mouse.move(0, 0);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await focusWithKeyboard(time);
  await expect(page.getByRole("tooltip")).toHaveText("2026 年 11 月 17 日 15:58:00 UTC+08:00");
  await time.click();
  await page.mouse.move(0, 0);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.getByRole("radio", { name: "只看我说的", exact: true }).click();
  await expect(time).toHaveText("15:58");
  await page.getByRole("radio", { name: "完整", exact: true }).click();
  await expect(time).toHaveText("15:58");
  await focusWithKeyboard(time);
  await time.hover();
  await page.mouse.move(0, 0);
  await expect(page.getByRole("tooltip")).toHaveText("2026 年 11 月 17 日 15:58:00 UTC+08:00");
  await page.keyboard.down("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.keyboard.down("Escape");
  await expect(time).toBeFocused();
  await page.keyboard.up("Escape");
  await time.press("Escape");
  await expect(time).toHaveCount(0);
});

test("Escape dismisses a hovered date before closing the conversation", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
  const time = page.locator(".message-time").first();
  await time.hover();
  await expect(page.getByRole("tooltip")).toHaveText("2026 年 11 月 17 日 15:58:00 UTC+08:00");
  await page.keyboard.down("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.mouse.move(0, 0);
  await page.keyboard.down("Escape");
  await expect(time).toBeVisible();
  await page.keyboard.up("Escape");
  await page.keyboard.press("Escape");
  await expect(time).toHaveCount(0);
});

test("a hovered date leaves Escape to the focused project search", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  const search = page.getByRole("searchbox");
  await search.fill("流式读取");
  await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
  await search.focus();
  const time = page.locator(".message-time").first();
  await time.hover();
  await expect(page.getByRole("tooltip")).toHaveText("2026 年 11 月 17 日 15:58:00 UTC+08:00");
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await expect(time).toBeVisible();
});

test("Escape prioritizes the focused date over an earlier hovered date", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
  const first = page.locator(".message-time").first();
  const second = page.locator(".message-time").nth(1);
  await first.hover();
  await focusWithKeyboard(second);
  await expect(page.getByRole("tooltip")).toHaveCount(2);
  await page.keyboard.down("Escape");
  await expect(page.getByRole("tooltip")).toHaveText("2026 年 11 月 17 日 15:58:00 UTC+08:00");
  await page.keyboard.down("Escape");
  await expect(page.getByRole("tooltip")).toHaveText("2026 年 11 月 17 日 15:58:00 UTC+08:00");
  await page.keyboard.up("Escape");
  await expect(second).toBeFocused();
});

test("held Escape does not clear search after dismissing a date", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  const search = page.getByRole("searchbox");
  await search.fill("流式读取");
  await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
  const time = page.locator(".message-time").first();
  await time.hover();
  await expect(page.getByRole("tooltip")).toHaveCount(1);
  await page.keyboard.down("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await search.focus();
  await page.keyboard.down("Escape");
  await expect(search).toHaveValue("流式读取");
  await expect(time).toBeVisible();
  await page.keyboard.up("Escape");
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
});

test("held Escape leaves conversation Find open after dismissing a date", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
  await page.getByRole("button", { name: "在对话中查找", exact: true }).click();
  const input = page.getByRole("searchbox", { name: "在对话中查找", exact: true });
  await input.fill("流式读取");
  const time = page.locator(".message-time").first();
  await focusWithKeyboard(time);
  await expect(page.getByRole("tooltip")).toHaveText("2026 年 11 月 17 日 15:58:00 UTC+08:00");
  await page.keyboard.down("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await input.focus();
  await page.keyboard.down("Escape");
  await expect(input).toHaveValue("流式读取");
  await page.keyboard.up("Escape");
  await page.keyboard.press("Escape");
  await expect(input).toHaveCount(0);
  await expect(time).toBeVisible();
});

test.describe("system timezone changes", () => {
  test.use({ timezoneId: "" });

  test("updates an open message after changing timezone without changing the local day", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "Live timezone emulation uses Chromium CDP");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setTimezoneOverride", { timezoneId: "Asia/Shanghai" });
    await page.goto("/");
    await page.getByRole("button", { name: "全部项目", exact: true }).click();
    await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
    const time = page.locator(".message-time").first();
    await expect(time).toHaveText("15:58");
    await cdp.send("Emulation.setTimezoneOverride", { timezoneId: "" });
    await cdp.send("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
    await page.evaluate(() => {
      const browser = globalThis as unknown as { dispatchEvent(event: Event): boolean };
      browser.dispatchEvent(new Event("focus"));
    });
    await expect(time).toHaveText("07:58");
    await focusWithKeyboard(time);
    await expect(page.getByRole("tooltip")).toHaveText("2026 年 11 月 17 日 07:58:00 UTC+00:00");
  });
});
