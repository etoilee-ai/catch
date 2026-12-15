// Waits and failures of the controls on the real engine: the engine holds a save (`/control`), the
// native shell fails or holds diagnostics, and the sample's isolated files give them something to show.
import { settled } from "../support/settle";
import { diagnosticsStandIn } from "./native-stand-in";
import { isolatedCodex } from "./sample";
import { control, expect, startOver, test } from "./test";

for (const state of ["pending", "failed"] as const) {
  test(`dismiss diagnostics while ${state}`, async ({ page }) => {
    await startOver({ faults: isolatedCodex });
    await diagnosticsStandIn(page, state);
    await page.goto("/");
    await page.getByRole("button", { name: "设置", exact: true }).click();
    await page.getByRole("button", { name: "来源与项目", exact: true }).click();
    await settled(page);
    await page.getByRole("button", { name: /个记录读不了/ }).click();
    await page.getByRole("button", { name: "查看诊断信息", exact: true }).click();
    const region = page.getByRole("region", { name: "诊断信息", exact: true });
    if (state === "failed") await expect(region.getByText("这次操作未能完成。请重试。")).toBeVisible();
    await region.getByRole("button", { name: "关闭诊断信息" }).click();
    await expect(region).toHaveCount(0);
    await expect(page.getByRole("button", { name: "查看诊断信息" })).toBeVisible();
  });
}

test("shows saving feedback only on the prompt being changed and removes disabled hover", async ({
  page,
}) => {
  await control({ method: "setPromptCommon", hold: true });
  await page.goto("/");
  await page.getByRole("button", { name: "我的提示词", exact: true }).click();
  const row = page.locator(".prompt").first();
  const pin = row.getByRole("button", { name: "标记为常用" });
  await pin.click();
  await expect(row.getByRole("status")).toHaveText("保存中…");
  const saving = row.getByRole("button", { name: "保存中…" });
  await expect(saving).toBeDisabled();
  await expect(saving).toHaveAttribute("aria-busy", "true");
  await saving.hover({ force: true });
  await expect(saving).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(page.getByText("保存中…", { exact: true })).toHaveCount(1);
  await expect(page.locator(".prompt-pin:enabled")).toHaveCount(0);
});

test("keyboard selection returns to a filter, while Tab leaves its menu without a focus trap", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "全部项目", exact: true }).click();
  const trigger = page.getByRole("button", { name: "所有 Agent", exact: true });
  await trigger.focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitemradio").first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitemradio").nth(1)).toBeFocused();
  await page.keyboard.press("End");
  await expect(page.getByRole("menuitemradio", { name: "Codex", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  const selected = page.getByRole("button", { name: "Codex", exact: true });
  await expect(selected).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("menuitemradio").last()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(selected).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByRole("radio", { checked: true })).toBeFocused();
  await selected.focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(selected).not.toBeFocused();
  // The native previous stop can be the project picker or the search field.
  await expect(page.locator(".filter-menu-button:focus, .search-field input:focus")).toHaveCount(1);
});

test("direction keys switch radio groups and tabs, and Tab skips the remaining choices", async ({ page }) => {
  await page.goto("/");
  const days = page.getByRole("radio", { name: "近 14 天", exact: true });
  await days.focus();
  await page.keyboard.press("ArrowRight");
  const weeks = page.getByRole("radio", { name: "近 12 周", exact: true });
  await expect(weeks).toBeChecked();
  await expect(weeks).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("radio", { name: "近 12 个月", exact: true })).not.toBeFocused();
  await page.getByRole("button", { name: "我的提示词", exact: true }).click();
  const all = page.getByRole("tab", { name: /^全部/ });
  await all.focus();
  await page.keyboard.press("ArrowLeft");
  const common = page.getByRole("tab", { name: /^常用/, selected: true });
  await expect(common).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(all).not.toBeFocused();
  // WebKit's native Tab policy may skip implicit button stops; focus must still reach the content.
  await expect(page.locator(".prompt button:focus")).toHaveCount(1);
});
