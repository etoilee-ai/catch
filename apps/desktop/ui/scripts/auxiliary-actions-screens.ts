import { expect, type Page } from "@playwright/test";

import {
  diagnosticsCopyStandIn,
  openDiagnosticCopy,
  type DiagnosticCopyState,
} from "../e2e-engine/design/diagnostics-copy-native.ts";
import { isolatedCodex } from "../e2e-engine/design/sample.ts";
import type { Shot } from "./screen-capture.ts";
import { openSourceSettings } from "./screen-navigation.ts";

export const server = "design";

async function showDiagnostics(page: Page, state: DiagnosticCopyState, focus = false, details = false) {
  const region = await openDiagnosticCopy(page);
  const copy = region.getByRole("button", { name: "复制诊断信息", exact: true });
  if (state !== "ready") {
    await copy.click();
    if (state === "pending") await copy.locator(".spinner").waitFor();
    else await expect(region.getByRole("alert")).toBeVisible();
  }
  if (details) await region.getByRole("button", { name: "详情", exact: true }).click();
  await page.mouse.move(0, 0);
  await copy.blur();
  if (focus) await copy.focus();
  await region.scrollIntoViewIfNeeded();
}

export const shots: Shot[] = [
  ...(["ready", "pending", "failed"] as const).map((state): Shot => ({
    file: `extra-auxiliary-diagnostics-${state}.png`,
    light: true,
    faults: isolatedCodex,
    setup: (page) => diagnosticsCopyStandIn(page, state),
    act: (page) => showDiagnostics(page, state, state === "failed"),
  })),
  {
    file: "extra-auxiliary-diagnostics-focus.png",
    light: true,
    faults: isolatedCodex,
    setup: (page) => diagnosticsCopyStandIn(page),
    act: (page) => showDiagnostics(page, "ready", true),
  },
  {
    file: "extra-auxiliary-diagnostics-copied.png",
    light: true,
    faults: isolatedCodex,
    setup: (page) => diagnosticsCopyStandIn(page),
    act: async (page) => {
      const region = await openDiagnosticCopy(page);
      const copy = region.getByRole("button", { name: "复制诊断信息", exact: true });
      await copy.click();
      await expect(copy).toHaveText("已复制");
      await page.mouse.move(0, 0);
      await copy.blur();
      await copy.focus();
      await region.scrollIntoViewIfNeeded();
    },
  },
  {
    file: "extra-auxiliary-diagnostics-details.png",
    light: true,
    faults: isolatedCodex,
    setup: (page) => diagnosticsCopyStandIn(page, "failed"),
    act: (page) => showDiagnostics(page, "failed", false, true),
  },
  {
    file: "extra-auxiliary-diagnostics-narrow-english.png",
    locale: "en-US",
    light: true,
    faults: isolatedCodex,
    setup: (page) => diagnosticsCopyStandIn(page, "failed"),
    act: async (page) => {
      await page.setViewportSize({ width: 720, height: 720 });
      const region = await openDiagnosticCopy(page, true);
      const copy = region.getByRole("button", { name: "Copy diagnostics", exact: true });
      await copy.click();
      await expect(region.getByRole("alert")).toBeVisible();
      await page.mouse.move(0, 0);
      await copy.blur();
      await copy.focus();
      await region.scrollIntoViewIfNeeded();
    },
  },
  {
    file: "extra-auxiliary-placement-focus.png",
    light: true,
    act: async (page) => {
      await openSourceSettings(page);
      await page.getByRole("button", { name: "归到项目", exact: true }).focus();
    },
  },
  ...(["pending", "failed", "ready"] as const).map((state): Shot => ({
    file: `extra-auxiliary-home-copy-${state}.png`,
    start: "markdown-library",
    light: true,
    setup: (page) => diagnosticsCopyStandIn(page, state),
    act: async (page) => {
      await page.getByRole("button", { name: "阅读今天的对话", exact: true }).click();
      const copy = page.getByRole("button", { name: "今日会话操作", exact: true });
      await copy.click();
      await page.getByRole("menuitem", { name: "复制今天的对话清单", exact: true }).click();
      if (state === "pending") await copy.locator(".spinner").waitFor();
      else if (state === "failed") await page.getByText(/没能复制/).waitFor();
      else await page.getByText(/已打码/).waitFor();
    },
  })),
];
