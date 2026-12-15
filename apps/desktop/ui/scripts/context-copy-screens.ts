import { expect, type Page } from "@playwright/test";
import { diagnosticsCopyStandIn } from "../e2e-engine/design/diagnostics-copy-native.ts";
import type { Shot } from "./screen-capture.ts";

export const server = "design";

async function target(page: Page, project: boolean, english = false) {
  if (project) await page.getByRole("button", { name: "catch-playground", exact: true }).click();
  else
    await page
      .getByRole("button", { name: english ? "Read today's conversations" : "阅读今天的对话", exact: true })
      .click();
  return page.getByRole("button", {
    name: project
      ? english
        ? "Copy context"
        : "复制上下文"
      : english
        ? "Today's conversation actions"
        : "今日会话操作",
    exact: true,
  });
}

export const shots: Shot[] = [
  ...[false, true].flatMap((project): Shot[] => [
    {
      file: `extra-context-copy-${project ? "project" : "home"}-ready.png`,
      start: project ? undefined : "markdown-library",
      light: true,
      act: async (page) => {
        await target(page, project);
      },
    },
    ...(["copied", "pending", "failed", "button-reset", "reset"] as const).map((state): Shot => ({
      file: `extra-context-copy-${project ? "project" : "home"}-${state}.png`,
      start: project ? undefined : "markdown-library",
      light: true,
      setup: (page) =>
        diagnosticsCopyStandIn(page, state === "pending" || state === "failed" ? state : "ready"),
      act: async (page) => {
        const copy = await target(page, project);
        await copy.focus();
        await copy.press("Enter");
        if (!project) await page.getByRole("menuitem", { name: "复制今天的对话清单", exact: true }).click();
        if (state === "pending") await copy.locator(".spinner").waitFor();
        else if (state === "failed")
          await page
            .locator(".copy-context-note")
            .getByText(/没能复制/)
            .waitFor();
        else {
          await page.getByText(/已打码 0 处，粘贴前请检查/).waitFor();
          if (state === "button-reset") await page.waitForTimeout(3500);
          if (state === "reset") await page.waitForTimeout(6500);
        }
        await page.mouse.move(0, 0);
      },
    })),
  ]),
  ...[false, true].map((project): Shot => ({
    file: `extra-context-copy-${project ? "project" : "home"}-narrow-english.png`,
    start: project ? undefined : "markdown-library",
    light: true,
    locale: "en-US",
    setup: (page) => diagnosticsCopyStandIn(page),
    act: async (page) => {
      await page.setViewportSize({ width: 720, height: 720 });
      await (await target(page, project, true)).click();
      if (!project)
        await page.getByRole("menuitem", { name: "Copy today's conversation list", exact: true }).click();
      await expect(page.getByText(/0 secrets masked/)).toBeVisible();
      await page.mouse.move(0, 0);
    },
  })),
];
