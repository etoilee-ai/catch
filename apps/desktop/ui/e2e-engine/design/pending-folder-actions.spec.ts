import { neverAnswers } from "./native-stand-in";
import { expect, setFaults, test } from "./test";

test("opening privacy settings stays busy with keyboard focus and no active hover", async ({ page }) => {
  test.skip(process.platform !== "darwin", "Protected folder access is a macOS system action");
  await setFaults({ unreadable: ["Downloads"] });
  await neverAnswers(page, ["openPrivacySettings"]);
  await page.goto("/");
  const button = page.getByRole("button", { name: "打开系统设置 ›", exact: true });
  await button.focus();
  await button.press("Enter");
  await expect(button).toHaveAttribute("aria-busy", "true");
  await expect(button).toHaveAttribute("aria-disabled", "true");
  await expect(button).toHaveJSProperty("disabled", false);
  await expect(button).toBeFocused();
  await expect(button.locator(".spinner")).toBeVisible();
  const color = await button.evaluate((element) => {
    const browser = globalThis as unknown as { getComputedStyle(element: unknown): { color: string } };
    return browser.getComputedStyle(element).color;
  });
  await button.hover();
  await expect(button).toHaveCSS("color", color);
  await expect(button).toHaveCSS("cursor", "progress");
  await button.click({ force: true });
  await button.press("Enter");
  await expect(button).toBeFocused();
  await expect(button).toHaveText("打开系统设置 ›");
});
