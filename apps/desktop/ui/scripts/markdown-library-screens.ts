import type { Page } from "@playwright/test";
import type { Shot } from "./screen-capture.ts";
import { openLibrarySettings } from "./screen-navigation.ts";
import type { Api } from "../src/api/api.ts";

export const server = "design";

async function openLibrary(page: Page) {
  await openLibrarySettings(page);
  await page.getByRole("button", { name: "阅读会话库", exact: true }).scrollIntoViewIfNeeded();
  await page
    .getByText(/已同步/)
    .last()
    .waitFor();
}

export const shots: Shot[] = [
  {
    file: "extra-settings-markdown-library.png",
    start: "markdown-library",
    light: true,
    act: openLibrary,
  },
  {
    file: "extra-settings-markdown-library-menu.png",
    start: "markdown-library",
    light: true,
    act: async (page) => {
      await openLibrary(page);
      await page.getByRole("button", { name: "会话库位置操作" }).click();
    },
  },
  {
    file: "extra-settings-markdown-library-paused.png",
    start: "markdown-library",
    light: true,
    act: async (page) => {
      await openLibrary(page);
      await page.getByRole("switch", { name: "自动更新" }).click();
      await page.getByRole("switch", { name: "自动更新", checked: false }).scrollIntoViewIfNeeded();
    },
  },
  {
    file: "extra-settings-markdown-library-saving.png",
    start: "markdown-library",
    light: true,
    prepare: (engine) => engine.control({ method: "setMarkdownGeneration", hold: true }),
    act: async (page) => {
      await openLibrary(page);
      await page.getByRole("switch", { name: "自动更新" }).press("Space");
      await page.locator('.markdown-library-switch[aria-busy="true"] .spinner').waitFor();
    },
  },
  {
    file: "extra-settings-markdown-library-save-failed.png",
    start: "markdown-library",
    light: true,
    prepare: (engine) =>
      engine.control({
        method: "setMarkdownGeneration",
        error: { kind: "failed", message: "Permission denied (os error 13)", retryable: true },
      }),
    act: async (page) => {
      await openLibrary(page);
      await page.getByRole("switch", { name: "自动更新" }).click();
      await page.getByText(/无法更改自动更新设置/).waitFor();
    },
  },
  ...(["confirm", "moving", "move-failed"] as const).map((state): Shot => ({
    file: `extra-settings-markdown-library-${state}.png`,
    start: "markdown-library",
    light: true,
    setup: async (page, engine) => {
      const home = await engine.homeDir();
      await page.addInitScript((folder) => {
        (globalThis as unknown as { catchNativeStandIn: Partial<Api> }).catchNativeStandIn = {
          pickDirectory: async () => folder,
        };
      }, home);
    },
    prepare: async (engine) => {
      if (state === "moving") await engine.control({ method: "moveMarkdownLibrary", hold: true });
      if (state === "move-failed")
        await engine.control({
          method: "moveMarkdownLibrary",
          error: { kind: "failed", message: "Permission denied (os error 13)", retryable: true },
        });
    },
    act: async (page) => {
      await openLibrary(page);
      await page.getByRole("button", { name: "会话库位置操作" }).click();
      await page.getByRole("menuitem", { name: "更改位置…" }).click();
      const move = page.getByRole("button", { name: "迁移会话库" });
      await move.scrollIntoViewIfNeeded();
      if (state !== "confirm") await move.click();
      if (state === "moving") await move.locator(".spinner").waitFor();
      if (state === "move-failed") await page.getByText(/没能完成会话库操作/).waitFor();
    },
  })),
];
