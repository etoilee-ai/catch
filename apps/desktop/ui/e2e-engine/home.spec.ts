// The home page, 要处理 and the first-run screen on the real engine: activity, what needs the
// user and entering Catch come from the Rust rules (ADR-0013). The fixture's times are moved so
// its latest conversation ended a minute ago.
import { readFileSync } from "node:fs";

import { expect, test } from "@playwright/test";

const port = process.env.CATCH_ENGINE_PORT ?? "4180";

test("start the UI under the packaged CSP", async ({ page, request }) => {
  expect((await request.post(`http://127.0.0.1:${port}/reset`)).status()).toBe(200);
  const config = JSON.parse(
    readFileSync(new URL("../../src-tauri/tauri.conf.json", import.meta.url), "utf8"),
  ) as { app: { security: { csp: string } } };
  const response = await page.goto("/");
  // The preview reaches the engine through its own origin, its one change to the packaged policy.
  const packaged = config.app.security.csp.replace(/(^|;\s*)connect-src(?=\s|;|$)/u, "$1connect-src 'self'");
  expect(response?.headers()["content-security-policy"]).toBe(packaged);
  await expect(page.getByRole("heading", { level: 1, name: /^今天/ })).toBeVisible();
});

test("open on the home page, read a project's activity and open it", async ({ page, request }) => {
  expect((await request.post(`http://127.0.0.1:${port}/reset`)).status()).toBe(200);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: /^今天/ })).toBeVisible();
  const row = page.getByRole("main").getByRole("button", { name: /^storefront/ });
  await row.locator(".activity-column").nth(13).hover();
  await expect(row.getByText(/^今天 · /)).toBeVisible();
  await page.getByRole("radio", { name: "近 12 周" }).click();
  await expect(page.getByText(/^近 12 周 · /)).toBeVisible();
  await row.click();
  await expect(page.getByRole("heading", { name: "storefront" })).toBeVisible();
});

test("what needs you is ordered by the engine, and an ignored one stays aside", async ({ page, request }) => {
  expect((await request.post(`http://127.0.0.1:${port}/reset`)).status()).toBe(200);
  await page.goto("/");
  // A failed turn and a finished one need the user; a turn the user stopped does not.
  const list = page.getByRole("list", { name: /^要处理/ });
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await expect(list.getByRole("listitem").first()).toContainText("账单导出");

  await list.getByRole("button", { name: /^忽略「账单导出/ }).click();
  await expect(list.getByText(/^账单导出/)).toHaveCount(0);

  // Ignoring is the engine's: after a reload the list still leaves it out.
  await page.reload();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await list.getByRole("button", { name: /^打开「结账页两栏布局/ }).click();
  await expect(page.getByRole("region", { name: "对话" })).toBeVisible();
  // Marking it seen waits for its transcript, which only recorded agent files give:
  // e2e-engine/agent-home/conversations.spec.ts covers that.
});

test("enter Catch from the first-run screen", async ({ page, request }) => {
  expect((await request.post(`http://127.0.0.1:${port}/reset?first-run`)).status()).toBe(200);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "找到了你的 3 个项目" })).toBeVisible();
  await page.getByRole("button", { name: "进入 Catch" }).click();
  await expect(
    page.getByRole("navigation", { name: "页面" }).getByRole("button", { name: "首页" }),
  ).toHaveAttribute("aria-current", "true");
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: /^今天/ })).toBeVisible();
});
