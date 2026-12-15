import type { Page } from "@playwright/test";
import { expect, test } from "./test";

import type { ThemePreference } from "../../src/lib/theme-preference";

async function openAppearance(page: Page) {
  await page.getByRole("button", { name: "设置", exact: true }).click();
  return page.getByRole("radiogroup", { name: "主题" });
}

test("follows the system by default and keeps an explicit choice across reloads", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-theme", "dark");
  let appearance = await openAppearance(page);
  const system = appearance.getByRole("radio", { name: "跟随系统" });
  await expect(system).toBeChecked();
  await page.emulateMedia({ colorScheme: "light" });
  await expect(root).toHaveAttribute("data-theme", "light");
  await expect(root).toHaveCSS("color-scheme", "light");

  await system.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(appearance.getByRole("radio", { name: "深色" })).toBeChecked();
  await expect(root).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(root).toHaveAttribute("data-theme", "dark");
  appearance = await openAppearance(page);
  await expect(appearance.getByRole("radio", { name: "深色" })).toBeChecked();

  await appearance.getByRole("radio", { name: "浅色" }).check();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(root).toHaveAttribute("data-theme", "light");
  await appearance.getByRole("radio", { name: "跟随系统" }).check();
  await expect(root).toHaveAttribute("data-theme", "dark");
});

test("applies the saved colors even before the app bundle loads", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await (await openAppearance(page)).getByRole("radio", { name: "浅色" }).check();
  await page.route("**/assets/*.js", (route) => route.abort());
  await page.reload();

  const root = page.locator("html");
  await expect(page.locator("#root")).toBeEmpty();
  await expect(root).toHaveAttribute("data-theme", "light");
  await expect(root).toHaveCSS("color-scheme", "light");
  await expect(root).toHaveCSS("background-color", "rgb(247, 248, 250)");
});

test("applies the choice and lets the user retry if saving fails", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "catch-theme") {
        Storage.prototype.setItem = setItem;
        throw new Error("Disk full");
      }
      setItem.call(this, key, value);
    };
  });
  await page.goto("/");
  await (await openAppearance(page)).getByRole("radio", { name: "浅色" }).check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  const problem = page.getByRole("alert").filter({ hasText: "主题已应用，但没能保存。" });
  await expect(problem).toBeVisible();
  // The browser's own words stay out of the sentence, behind the 「详情」 that ends it.
  await expect(problem).not.toContainText("Disk full");
  await expect(page.getByText("Disk full", { exact: true })).toHaveCount(0);
  const toggle = page.getByRole("button", { name: "详情", exact: true });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const block = page.locator(".details-block");
  await expect(block.locator("pre")).toHaveText("Disk full");
  await expect(block.getByRole("button", { name: "复制", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(problem).toHaveCount(0);
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

test("keeps the native window on the latest choice and lets the user retry an error", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("catch-theme", "dark"));
  await page.goto("/");
  const windowTheme = await page.evaluateHandle(() => {
    const calls: ThemePreference[] = [];
    let release = () => {};
    let failLight = true;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const browser = globalThis as unknown as Window;
    browser.catchTheme.connectWindowTheme(async (preference) => {
      calls.push(preference);
      if (preference === "dark") await pending;
      if (preference === "light" && failLight) {
        failLight = false;
        throw new Error("Window unavailable");
      }
    });
    return { calls, release };
  });
  const calls = () => windowTheme.evaluate((state) => state.calls);
  await expect.poll(calls).toEqual(["dark"]);
  const appearance = await openAppearance(page);
  const light = appearance.getByRole("radio", { name: "浅色" });
  await light.check();
  await appearance.getByRole("radio", { name: "跟随系统" }).check();
  expect(await calls()).toEqual(["dark"]);
  await windowTheme.evaluate((state) => state.release());
  await expect.poll(calls).toEqual(["dark", "system"]);

  await light.check();
  const problem = page.getByRole("alert").filter({ hasText: "没能切换窗口的主题。" });
  await expect(problem).toBeVisible();
  await page.getByRole("button", { name: "详情", exact: true }).click();
  await expect(page.locator(".details-block pre")).toHaveText("Window unavailable");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect.poll(calls).toEqual(["dark", "system", "light", "light"]);
  await expect(problem).toHaveCount(0);
});
