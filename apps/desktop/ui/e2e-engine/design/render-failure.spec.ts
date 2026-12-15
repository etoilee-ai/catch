// What a render failure leaves usable. The engine answers what it holds; the fault is a corrupted
// answer between the server and the page, so the browser changes the wire payload (ADR-0013).
import { breakFirstEntry, corrupt } from "../support/corrupt";
import { expect, test } from "./test";

test("a page render failure keeps navigation and retries available", async ({ page }) => {
  await corrupt(page, "projectActivity", () => [null]);
  await page.goto("/");
  await expect(page.getByText("这个页面显示失败", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.getByText("这个页面显示失败", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  await expect(page.getByRole("heading", { name: "全部项目", exact: true })).toBeVisible();
});

test("a broken message leaves the conversation controls and other messages readable", async ({ page }) => {
  await corrupt(page, "chatHistory", breakFirstEntry);
  await page.goto("/");
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  await page.getByRole("button", { name: /^把 Codex 适配器改成流式读取/ }).click();
  const transcript = page.getByRole("group", { name: "对话记录" });
  await expect(transcript.getByText("这条内容显示失败", { exact: true })).toBeVisible();
  await expect(transcript.locator(".message").first()).toBeVisible();
  await expect(page.getByRole("radio", { name: "完整", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "关闭，回到时间轴", exact: true }).click();
  await expect(page.getByRole("heading", { name: "全部项目", exact: true })).toBeVisible();
});
