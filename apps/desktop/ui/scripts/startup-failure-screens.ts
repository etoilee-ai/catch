import { expect } from "@playwright/test";

import { openStreamingConversation } from "../e2e-engine/design/sample.ts";
import type { Shot } from "./screen-capture.ts";

export const server = "design";

export const shots: Shot[] = [
  {
    file: "extra-startup-protocol-failure.png",
    light: true,
    prepare: (engine) => engine.controlAgent({ open: "protocol_error" }),
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "接着做", exact: true }).click();
      await expect(
        page.getByText("Agent 返回了通信协议错误。请更新 Agent CLI 和 Catch 后重试。"),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "详情" })).toHaveAttribute("aria-expanded", "false");
    },
  },
  {
    file: "extra-startup-protocol-details.png",
    prepare: (engine) => engine.controlAgent({ open: "protocol_error" }),
    act: async (page) => {
      await openStreamingConversation(page);
      await page.getByRole("button", { name: "接着做", exact: true }).click();
      const detail = page.getByRole("button", { name: "详情" });
      await detail.click();
      await expect(page.getByText(/阶段：打开会话/)).toBeVisible();
      await detail.click();
      await expect(page.getByText(/阶段：打开会话/)).toBeHidden();
      await detail.click();
    },
  },
];
