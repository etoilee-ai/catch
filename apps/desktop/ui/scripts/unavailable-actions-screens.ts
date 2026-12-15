import { neverAnswers } from "../e2e-engine/design/native-stand-in.ts";
import type { Shot } from "./screen-capture.ts";
import { openPage, openSourceSettings, openStreamingConversation } from "./screen-navigation.ts";

export const server = "design";

export const shots: Shot[] = [
  {
    file: "extra-unavailable-merge-picker.png",
    light: true,
    prepare: (engine) => engine.control({ method: "mergeProject", hold: true }),
    act: async (page) => {
      await openSourceSettings(page);
      await page.getByRole("button", { name: "「catch-playground」的更多操作" }).click();
      await page.getByRole("menuitem", { name: "和另一个项目合并" }).click();
      await page.getByRole("button", { name: "选要合进来的项目" }).click();
      await page.getByRole("menuitemradio", { name: /^catch（/ }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "合并", exact: true }).click();
      await page.locator('.settings-actions button[aria-busy="true"]').waitFor();
      await page.locator(".settings-panel .filter-menu-button").hover();
    },
  },
  {
    file: "extra-unavailable-place-picker.png",
    light: true,
    prepare: (engine) => engine.control({ method: "placeSession", hold: true }),
    act: async (page) => {
      await openSourceSettings(page);
      await page.getByRole("button", { name: "归到项目", exact: true }).click();
      const list = page.getByRole("list", { name: "对话", exact: true });
      await list.getByRole("button", { name: "归到项目", exact: true }).first().click();
      await page.getByRole("menuitemradio", { name: /^catch（/ }).click();
      const picker = list.locator('.filter-menu-button[aria-busy="true"]');
      await picker.waitFor();
      await picker.hover();
    },
  },
  {
    file: "extra-unavailable-reconnect-alternative.png",
    light: true,
    prepare: (engine) => engine.controlAgent({ open: "occupied" }),
    act: async (page, engine) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "接着做", exact: true }).click();
      await page.getByRole("button", { name: "带上下文新开对话" }).waitFor();
      await engine.control({ method: "chatClose", hold: true });
      await page.getByRole("button", { name: "重新连接", exact: true }).click();
      await page.getByRole("button", { name: "带上下文新开对话" }).hover();
    },
  },
  {
    file: "extra-unavailable-reveal-hover.png",
    light: true,
    setup: (page) => neverAnswers(page, ["revealArtifact"]),
    act: async (page) => {
      await openPage("资料")(page);
      const reveal = page.getByRole("button", { name: "在 Finder 中显示", exact: true }).first();
      await reveal.click();
      await page.locator('.artifact-icon-button[aria-busy="true"]').waitFor();
      await reveal.hover();
    },
  },
];
