import { settled } from "../support/settle";
import { neverAnswers } from "./native-stand-in";
import type { Locator } from "@playwright/test";
import { openStreamingConversation } from "./sample";
import { control, controlAgent, expect, test } from "./test";

function styleValue(button: Locator, property: "color" | "backgroundColor") {
  return button.evaluate((element, name) => {
    const browser = globalThis as unknown as {
      getComputedStyle(element: unknown): { color: string; backgroundColor: string };
    };
    return browser.getComputedStyle(element)[name];
  }, property);
}

test("a project being merged disables its project picker", async ({ page }) => {
  await control({ method: "mergeProject", hold: true });
  await page.goto("/");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "来源与项目", exact: true }).click();
  await settled(page);
  await page.getByRole("button", { name: "「catch-playground」的更多操作" }).click();
  await page.getByRole("menuitem", { name: "和另一个项目合并" }).click();
  await page.getByRole("button", { name: "选要合进来的项目" }).click();
  await page.getByRole("menuitemradio", { name: /^catch（/ }).click();
  const merge = page.getByRole("alertdialog").getByRole("button", { name: "合并", exact: true });
  await merge.click();
  await expect(merge).toHaveAttribute("aria-busy", "true");
  const picker = page.locator(".settings-panel .filter-menu-button");
  await expect(picker).toBeDisabled();
  await picker.hover();
  await expect(picker).toHaveCSS("cursor", "default");
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("moving a conversation keeps picker focus through pending and failure recovery", async ({ page }) => {
  await control({ method: "placeSession", hold: true });
  await page.goto("/");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "来源与项目", exact: true }).click();
  await settled(page);
  await page.getByRole("button", { name: "归到项目", exact: true }).click();
  const list = page.getByRole("list", { name: "对话", exact: true });
  const picker = list.getByRole("button", { name: "归到项目", exact: true }).first();
  await picker.click();
  await page.getByRole("menuitemradio", { name: /^catch（/ }).press("Enter");
  await expect(picker).toHaveAttribute("aria-busy", "true");
  await expect(picker).toHaveAttribute("aria-disabled", "true");
  await expect(picker).toHaveJSProperty("disabled", false);
  await expect(picker).toBeFocused();
  await picker.hover();
  await expect(picker).toHaveCSS("cursor", "progress");
  await picker.click({ force: true });
  await picker.press("ArrowDown");
  await expect(list.getByRole("menu")).toHaveCount(0);
  await control({ method: "placeSession", error: { kind: "store_busy" } });
  await expect(picker).not.toHaveAttribute("aria-busy", "true");
  await expect(picker).not.toHaveAttribute("aria-disabled", "true");
  await expect(picker).toBeFocused();
  await picker.press("ArrowDown");
  await expect(list.getByRole("menu")).toBeVisible();
});

test("disabled alternatives have no hover feedback while reconnecting an occupied conversation", async ({
  page,
}) => {
  await controlAgent({ open: "occupied" });
  await page.goto("/");
  await openStreamingConversation(page);
  await page.getByRole("button", { name: "接着做", exact: true }).click();
  const startNew = page.getByRole("button", { name: "带上下文新开对话" });
  await expect(startNew).toBeVisible();
  await control({ method: "chatClose", hold: true });
  await page.getByRole("button", { name: "重新连接", exact: true }).click();
  await expect(startNew).toBeDisabled();
  const color = await styleValue(startNew, "color");
  await startNew.hover();
  await expect(startNew).toHaveCSS("color", color);
  await expect(startNew).toHaveCSS("cursor", "default");
  await control({ method: "chatClose" });
  await expect(startNew).toBeEnabled();
});

test("a pending Finder action keeps focus and shows progress without hover feedback", async ({ page }) => {
  await neverAnswers(page, ["revealArtifact"]);
  await page.goto("/");
  await page.getByRole("button", { name: "资料", exact: true }).click();
  const reveal = page.getByRole("button", { name: "在 Finder 中显示", exact: true }).first();
  await reveal.focus();
  await page.keyboard.press("Enter");
  await expect(reveal).toHaveAttribute("aria-busy", "true");
  const background = await styleValue(reveal, "backgroundColor");
  await reveal.hover();
  await expect(reveal).toHaveCSS("background-color", background);
  await expect(reveal).toHaveCSS("cursor", "progress");
  await expect(reveal).toHaveAttribute("aria-disabled", "true");
  await expect(reveal).toBeFocused();
});
