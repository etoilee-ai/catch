import { openStreamingConversation, streamingAgent } from "../e2e-engine/design/sample.ts";
import type { Shot } from "./screen-capture.ts";

export const server = "design";

export const shots: Shot[] = [
  {
    file: "extra-resume-disabled-hover.png",
    light: true,
    prepare: (engine) => engine.controlAgent({ missingCli: [streamingAgent] }),
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("heading", { name: "需要安装 Codex CLI" }).waitFor();
      await page.getByRole("button", { name: "接着做", exact: true }).hover();
    },
  },
  {
    file: "extra-resume-disabled-menu.png",
    light: true,
    prepare: (engine) => engine.controlAgent({ missingCli: [streamingAgent] }),
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("heading", { name: "需要安装 Codex CLI" }).waitFor();
      await page.getByRole("button", { name: "换个 Agent 接着做或复制上下文" }).click();
    },
  },
];
