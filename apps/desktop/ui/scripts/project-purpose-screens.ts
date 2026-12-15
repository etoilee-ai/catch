import type { Page } from "@playwright/test";

import type { Shot } from "./screen-capture.ts";
import { openPage } from "./screen-navigation.ts";

const openProject = openPage("catch-playground");
const openEditor = async (page: Page) => {
  await openProject(page);
  await page.getByRole("button", { name: "编辑项目描述" }).click();
};

/** The design sample, read by the real engine. */
export const server = "design";

export const shots: Shot[] = [
  { file: "extra-project-editing.png", light: true, act: openEditor },
  {
    file: "extra-project-description.png",
    light: true,
    act: async (page) => {
      await openEditor(page);
      const purpose = page.getByRole("textbox", { name: "这是做什么的" });
      const original =
        (await purpose.inputValue()) || (await page.locator(".project-band-purpose").innerText());
      await purpose.fill([original, original, original].join("\n"));
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await page.getByRole("button", { name: "查看全部" }).click();
    },
  },
];
