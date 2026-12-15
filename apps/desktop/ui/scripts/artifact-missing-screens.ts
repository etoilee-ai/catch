import { rm } from "node:fs/promises";
import { join } from "node:path";

import type { DevServerClient } from "../e2e-engine/dev-server.ts";
import type { Shot } from "./screen-capture.ts";
import { openPage } from "./screen-navigation.ts";

export const server = "design";
const openArtifacts = openPage("资料");

// Only the disposable fixture home is changed; its recorded write remains in the engine's archive.
async function removeDocument(engine: DevServerClient) {
  await rm(join(await engine.homeDir(), "Downloads/示例/client/catch-playground/docs/adapter-streaming.md"));
}

export const shots: Shot[] = [
  { file: "extra-artifacts-missing-hidden.png", light: true, prepare: removeDocument, act: openArtifacts },
  {
    file: "extra-artifacts-missing-menu.png",
    light: true,
    prepare: removeDocument,
    act: async (page) => {
      await openArtifacts(page);
      await page.getByRole("button", { name: "更多选项" }).click();
    },
  },
  {
    file: "extra-artifacts-missing-shown.png",
    light: true,
    prepare: removeDocument,
    act: async (page) => {
      await openArtifacts(page);
      await page.getByRole("button", { name: "更多选项" }).click();
      await page.getByRole("menuitemcheckbox", { name: "显示找不到文件的资料" }).click();
    },
  },
  {
    file: "extra-artifacts-only-missing.png",
    light: true,
    prepare: removeDocument,
    act: async (page) => {
      await openArtifacts(page);
      await page.getByRole("searchbox", { name: "搜索资料" }).fill("adapter-streaming");
    },
  },
];
