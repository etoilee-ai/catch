import { expect, test } from "./test";
import { settled } from "../support/settle";

test("lists same-named folders separately and opens the selected project", async ({ page }) => {
  await page.goto("/");
  const main = page.getByRole("main");
  const adapter = main.getByRole("button", { name: /^work（adapter）/ });
  const layout = main.getByRole("button", { name: /^work（layout）/ });
  await expect(adapter).toBeVisible();
  await expect(layout).toBeVisible();
  await expect(main.getByRole("button", { name: /^origin（catch）/ })).toBeVisible();
  await expect(main.getByRole("button", { name: /^origin（notes）/ })).toBeVisible();
  await page.getByRole("radio", { name: "近 12 周" }).click();
  await expect(adapter.getByRole("img")).toHaveAccessibleName(/近 12 周.*Claude Code 1 个对话/);
  await expect(layout.getByRole("img")).toHaveAccessibleName(/近 12 周.*Codex 1 个对话/);
  await adapter.press("Enter");
  await expect(main.getByRole("heading", { name: "work（adapter）" })).toBeVisible();
  await expect(main.getByText("整理适配器的待办。", { exact: true }).first()).toBeVisible();
});

test("restores the focused project's day when the pointer leaves another project", async ({ page }) => {
  await page.goto("/");
  await settled(page);
  const main = page.getByRole("main");
  const adapter = main.getByRole("button", { name: /^work（adapter）/ });
  const layout = main.getByRole("button", { name: /^work（layout）/ });
  await expect(adapter.locator(".activity-column")).toHaveCount(14);
  await adapter.focus();
  await adapter.press("ArrowLeft");
  await layout.locator(".activity-column").last().hover();
  await expect(adapter.locator(".activity-card")).toHaveCount(0);
  await expect(layout.locator(".activity-card")).toHaveCount(1);
  await main.locator(".home-name").last().hover();
  await expect(adapter.locator(".activity-column").nth(12)).toHaveAttribute("data-hovered", "true");
  await expect(main.locator(".activity-card")).toHaveCount(1);
});
