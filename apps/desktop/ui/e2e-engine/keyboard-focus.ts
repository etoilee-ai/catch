import { expect, type Locator } from "@playwright/test";

export async function focusWithKeyboard(target: Locator) {
  const page = target.page();
  // macOS WebKit defaults to tabbing only between text fields; Option includes all controls.
  const tab =
    process.platform === "darwin" && page.context().browser()?.browserType().name() === "webkit"
      ? "Alt+Tab"
      : "Tab";
  await target.focus();
  // A click inside text can leave WebKit's backward starting point inside the same element.
  await page.keyboard.press(tab);
  await expect(target).not.toBeFocused();
  await page.keyboard.press(`Shift+${tab}`);
  await expect(target.and(page.locator(":focus-visible"))).toBeFocused();
}
